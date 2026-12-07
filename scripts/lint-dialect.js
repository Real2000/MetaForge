#!/usr/bin/env node
/**
 * BE-C2（2026-11-23）方言闭环审计门禁：lint:dialect
 *
 * 背景：BE-C1 已把业务 SQL 收敛到 dal 统一出口（方言层可拦截全部 SQL）；BE-C2 在此之上把建表
 * DDL 也经方言层（db.js db.exec 包装点注入 translate）。本工具回答验收问题：
 *   「dm/kingbase 方言 translate 单测通过；warning 清单为 0 或有替代」
 *
 * 机制：
 *   1. 词法提取（字符串/注释感知状态机）全库 SQL 字面量——db.exec(...)（DDL）、
 *      dal.q/getq/runq/exec/pluck(...)（业务出口）、db.prepare(...)（框架层）三类调用点的第一实参；
 *      模板插值 ${...} 以 __EXPR__ 占位（片段级翻译足以覆盖文本级方言规则）；
 *   2. 每条 SQL 对 dm / kingbase 双方言 translate；
 *   3. warnings 按签名归类：`<方言>::<构造名>`（未映射构造名 / INSERT OR IGNORE|REPLACE 类别前缀），
 *      与 scripts/dialect-baseline.json 的 alternatives 登记表比对——
 *      **未登记的 warning 即失败**；已登记 = 验收认可的「有替代」；
 *   4. downgrades（FTS5/vec0 虚表跳过等已确认降级）单独报告，不构成阻塞。
 *
 * 用法：
 *   node scripts/lint-dialect.js            # 审计（CI 门禁）
 *   node scripts/lint-dialect.js --update   # 把当前 warnings 写入登记表（仅新增替代方案时用）
 *
 * 与既有 scripts/dialect-audit.js（2026-11-22）的关系：audit 为启发式构造分布统计 +
 * translate 冒烟（进度度量视角）；本工具为闭环验收门禁（逐条 SQL 字面量提取 → 双方言
 * 翻译 → 未登记 warning 必须为 0）。CI 门禁入口为 lint:dialect。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SCAN_DIRS = ['src-server'];
const BASELINE = path.join(__dirname, 'dialect-baseline.json');
const { translate } = require('../src-server/lib/sql-dialect');

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile() && p.endsWith('.js')) out.push(p);
  }
  return out;
}

/* ---------- 词法状态机（与 dal-codemod 同源思路：字符串/注释感知，括号配对） ---------- */

function skipString(src, i) {
  const q = src[i]; i++;
  while (i < src.length) {
    if (src[i] === '\\') { i += 2; continue; }
    if (q === '`' && src[i] === '$' && src[i + 1] === '{') {
      i += 2; let depth = 1;
      while (i < src.length && depth > 0) {
        const c = src[i];
        if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === '`' || c === "'" || c === '"') { i = skipString(src, i); continue; }
        i++;
      }
      continue;
    }
    if (src[i] === q) return i + 1;
    i++;
  }
  return i;
}

function matchParen(src, open) {
  let depth = 0, i = open;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipString(src, i); continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}

/** 提取三类调用点的第一实参 SQL 字面量（模板 ${} → __EXPR__）；返回 [{file, line, sql}] */
function extractSqlLiterals(src, rel) {
  const out = [];
  const re = /\b(db\.exec|db\.prepare|dal\.(?:q|getq|runq|exec|pluck))\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    // 第一实参起点：跳过空白/注释
    let i = open + 1;
    while (i < src.length && /[\s]/.test(src[i])) i++;
    const ch = src[i];
    if (ch !== "'" && ch !== '"' && ch !== '`') continue; // 动态拼接/变量 → 跳过（片段级审计覆盖不到，构造类别登记兜底）
    const end = skipString(src, i);
    let sql = src.slice(i + 1, end - 1);
    // PG-1（2026-11-23）：源码切片保留 JS 转义（如 datetime(\'now\',\'localtime\')），与运行时真实
    // SQL 不一致——方言改写按运行时文本匹配，转义残留造成漏匹配假阴性（datetime 残留网首跑
    // 暴露：auth/payment/security 的转义形态 10 处被误报残留）。统一反转义为运行时文本。
    sql = sql.replace(/\\(['"\\$`])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
    // 模板插值占位（避免把 JS 表达式当 SQL 翻译）
    sql = sql.replace(/\$\{[^}]*\}/g, '__EXPR__');
    if (!sql.trim()) continue;
    const line = src.slice(0, m.index).split('\n').length;
    out.push({ file: rel, line, sql, kind: m[1] });
  }
  return out;
}

/** 把 translate 的 warning 文本解析为稳定签名：`<构造名>`（方言维度在外层拼接） */
function warningSignature(msg) {
  let m = /^未映射的 SQLite 专有构造：([^（]+)（/.exec(msg);
  if (m) return m[1].trim();
  m = /^(INSERT OR [A-Z]+)：/.exec(msg);
  if (m) return m[1];
  return String(msg).split('：')[0].slice(0, 40); // 未知形态 → 前缀兜底（新类别显式暴露）
}

/**
 * 值位置裸双引号 token 检测（第七类守卫核心，2026-12-07）。
 * 判定：标识符形态的双引号 token，前置上下文（吃掉紧邻的空白/左括号/逗号后取末词）
 * 是对象引用关键字（FROM/JOIN/BY/KEY 等）→ 合法标识符引用，放行；否则视为误写的
 * 字符串字面量 → 命中（= 右侧 / VALUES 元组 / 标量函数参数 / IN 列表均为值位置）。
 * 词法先行：①单引号字符串内容整体置空格（'' 双写转义不终止）——防 JSON 文本值内的
 * 双引号键名被误判（localbridge.js poll 的 result JSON 实测暴露）；②"__EXPR__" 为提取器
 * 模板插值占位符（动态表名/列名引用的运行时形态），非静态可判定，跳过交测试兜底。
 */
function findDoubleQuotedValueLiterals(sql) {
  const hits = [];
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") { // 单引号字符串：内容与引号逐位置空格，保持位置对齐
      out += ' ';
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") { out += '  '; i += 2; continue; }
        if (sql[i] === "'") { out += ' '; i++; break; }
        out += ' ';
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  const re = /"([A-Za-z_][A-Za-z0-9_]*)"/g;
  const REF_KEYWORDS = new Set(['FROM', 'JOIN', 'INTO', 'TABLE', 'ON', 'BY', 'USING', 'REFERENCES',
    'CONSTRAINT', 'KEY', 'INDEX', 'CONFLICT', 'EXCLUDED', 'UPDATE', 'ALTER', 'CREATE', 'DROP',
    'COLUMN', 'COLLATE', 'SELECT', 'RETURNING', 'DISTINCT', 'CASCADE', 'TRIGGER', 'VIEW']);
  let m;
  while ((m = re.exec(out))) {
    if (m[1] === '__EXPR__') continue;
    const before = out.slice(0, m.index).replace(/[\s(,]+$/, '');
    const prevWord = ((before.match(/[A-Za-z_][A-Za-z0-9_]*$/) || [''])[0]).toUpperCase();
    if (REF_KEYWORDS.has(prevWord)) continue;
    hits.push(m[0]);
  }
  return hits;
}

/* ---------- 审计主流程 ---------- */

function main() {
  const doUpdate = process.argv.includes('--update');
  const files = [];
  for (const d of SCAN_DIRS) {
    const abs = path.join(ROOT, d);
    if (fs.existsSync(abs)) walk(abs, files);
  }

  const allSql = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    allSql.push(...extractSqlLiterals(fs.readFileSync(f, 'utf8'), rel));
  }

  // 双方言翻译 → 归类
  const warnBySig = new Map();   // 签名 → { dialects:Set, count, samples:[file:line] }
  const downgrades = [];
  for (const item of allSql) {
    for (const dialect of ['dm', 'kingbase']) {
      const t = translate(item.sql, dialect);
      for (const w of t.warnings) {
        const sig = `${dialect}::${warningSignature(w)}`;
        if (!warnBySig.has(sig)) warnBySig.set(sig, { dialects: new Set(), count: 0, samples: [] });
        const e = warnBySig.get(sig);
        e.dialects.add(dialect); e.count++;
        if (e.samples.length < 3) e.samples.push(`${item.file}:L${item.line}`);
      }
      for (const dg of t.downgrades) {
        const key = `${dialect}::${dg.kind}`;
        if (!downgrades.some(x => x.key === key)) downgrades.push({ key, note: dg.note, samples: [`${item.file}:L${item.line}`] });
      }
    }
  }

  const base = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : { alternatives: {} };
  base.alternatives = base.alternatives || {};

  const unregistered = [...warnBySig.entries()].filter(([sig]) => !base.alternatives[sig]);

  if (doUpdate) {
    for (const [sig] of unregistered) base.alternatives[sig] = '';
    fs.writeFileSync(BASELINE, JSON.stringify(base, null, 2) + '\n', 'utf8');
    console.log(`[lint:dialect] 登记表已更新：新增 ${unregistered.length} 项待补替代说明（scripts/dialect-baseline.json）`);
  }

  // 报告
  console.log('==== BE-C2 方言闭环审计 ====');
  console.log(`SQL 提取：${allSql.length} 条（db.exec DDL + dal 出口 + db.prepare 框架层）`);
  console.log(`downgrades（已确认降级，非阻塞）：${downgrades.length} 项`);
  for (const d of downgrades) console.log(`  ↘ ${d.key}：${d.note}（样本 ${d.samples[0]}）`);
  console.log(`warning 类别：${warnBySig.size} 项（${unregistered.length} 项未登记）`);
  for (const [sig, e] of warnBySig) {
    const ok = base.alternatives[sig];
    console.log(`  ${ok ? '✓ 已登记替代' : '✗ 未登记'} ${sig}（×${e.count}，样本 ${e.samples.join(' ')}）${ok ? `：${ok}` : ''}`);
  }

  // ---- TECH-01（2026-12-03）：SQLite 专属 JSON 函数族裸文本守卫 ----
  // 背景：wf-templates 的 json_each 云端 PG 暴露（方言差异第四类）。词法提取器只抓 dal/db.exec
  // 第一实参，JS 三元分支里的 sqlite 分支串不可见——这里做全文件裸文本扫描兜底：
  // 出现表函数/写函数族且该文件无「currentDialect 方言分支」标记即失败（修复范式见 wf-templates.js）。
  const JSON_FN = /\b(json_each|json_tree|json_group_array|json_quote|json_patch|json_insert|json_set|json_remove)\s*\(/;
  const jsonViolations = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const text = fs.readFileSync(f, 'utf8');
    if (JSON_FN.test(text) && !/\bcurrentDialect\s*\(/.test(text)) jsonViolations.push(rel);
  }
  if (jsonViolations.length) {
    console.error('\n==== JSON 函数族方言守卫失败（TECH-01）====');
    console.error('以下文件使用了 sqlite 专属 JSON 函数但没有 currentDialect() 方言分支：');
    for (const v of jsonViolations) console.error(`  ✗ ${v}`);
    console.error('修复范式：按 wf-templates.js 三分支写法（sqlite json_* ↔ PG/kingbase jsonb_*，2026-12-03 提交 31344d0）。');
    process.exit(1);
  }
  console.log('JSON 函数族方言守卫（TECH-01）：0 违规');

  // ---- BugFix 守卫（2026-12-04）：IS 参数化比较（方言差异第五类）----
  // 背景：departments/dingtalk 的 `parent_id IS` + 占位符写法在 SQLite 合法，PG/金仓语法不允许 IS
  // 右接参数占位符——云上 PG 实测「创建部门」全量失败（syntax error at or near "$1"），smoke 走
  // sqlite 无法暴露。IS 参数化比较一律零容忍：修复范式为 null/非 null 双 SQL 分支
  // （departments.js nextOrder，2026-12-04 提交），不存在需要登记的合法场景。
  // 正则注：? 为非词字符，尾部不能用 \b（负向探针实测漏拦）；注释里描述此问题请写「IS 参数化」，
  // 勿写字面 IS+空格+? 示例（会被本守卫命中）。
  const IS_PARAM = /\bIS\s+(NOT\s+)?\?/;
  const isParamViolations = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const text = fs.readFileSync(f, 'utf8');
    const m = text.match(IS_PARAM);
    if (m) isParamViolations.push(rel + '（' + (m[0].replace(/\s+/g, ' ').trim()) + '）');
  }
  if (isParamViolations.length) {
    console.error('\n==== IS 参数化比较方言守卫失败（2026-12-04）====');
    console.error('PG/金仓不允许 IS ?（IS 仅接 NULL / NOT NULL / DISTINCT FROM），以下文件命中：');
    for (const v of isParamViolations) console.error(`  ✗ ${v}`);
    console.error('修复范式：null / 非 null 双 SQL 分支（见 departments.js nextOrder，2026-12-04）。');
    process.exit(1);
  }
  console.log('IS 参数化比较方言守卫（2026-12-04）：0 违规');

  // ---- BugFix 守卫（2026-12-04）：星号投影与聚合混用（方言差异第六类）----
  // 背景：stats 用量汇总的投影写法为「全部列 + 聚合列」+ GROUP BY——sqlite 宽容（非聚合列取任意
  // 行值），PG/金仓严格拒绝（非聚合列必须入 GROUP BY）→ 云上 PG 全量 500，smoke 走 sqlite 无法
  // 暴露。修复范式：显式列（group key + 聚合值），见 stats.js /usage/summary（2026-12-04 提交）。
  // 判定规则：星号投影后同语句内出现聚合函数（SUM/COUNT/AVG/MIN/MAX/TOTAL/GROUP_CONCAT 带括号）
  // 或 GROUP BY 子句即命中；语句边界为引号/分号（跨字面量拼接不追认，属本守卫已知的盲区，
  // 由 smoke 的端点级回归断言补位）。带聚合的查询一律禁止星号投影。
  // 注释书写纪律：同 IS 守卫——注释里勿出现可被本正则命中的示例字面量。
  const STAR_AGG = /SELECT\s+\*[^;'`]*?(?:\bGROUP\s+BY\b|\b(?:SUM|COUNT|AVG|MIN|MAX|TOTAL|GROUP_CONCAT)\s*\()/i;
  const starAggViolations = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const text = fs.readFileSync(f, 'utf8');
    const m = text.match(STAR_AGG);
    if (m) starAggViolations.push(rel + '（' + (m[0].replace(/\s+/g, ' ').trim().slice(0, 60) + '…') + '）');
  }
  if (starAggViolations.length) {
    console.error('\n==== 星号投影聚合守卫失败（2026-12-04）====');
    console.error('带聚合函数的查询禁止星号投影（PG/金仓要求非聚合列入 GROUP BY，sqlite 之外的轨道必炸）：');
    for (const v of starAggViolations) console.error(`  ✗ ${v}`);
    console.error('修复范式：显式列出 group key 与聚合列（见 stats.js /usage/summary，2026-12-04）。');
    process.exit(1);
  }
  console.log('星号投影聚合守卫（2026-12-04）：0 违规');

  // ---- BugFix 守卫（2026-12-07）：双引号字符串字面量（方言差异第七类）----
  // 背景：SQLite 对值位置的裸双引号 token 有「标识符解析失败则回退字符串」的历史宽容，
  // PG/dm/金仓严格按标准把双引号解析为标识符（列名）→ 云端 PG 报「列不存在」。线上已炸
  // 两处：HITL 确认卡审批行 INSERT（tool_approvals 行插不进 → local_exec 等需确认的工具
  // 在对话链路全灭，用户侧表现为「技术问题」）与会话分支历史查询 IFNULL 默认值；此前
  // agents.js 还有一例（已修）。值位置（= 右侧 / VALUES 元组 / 标量函数参数 / IN 列表）
  // 的裸双引号 token 不存在合法场景，零容忍；对象引用位置（FROM/JOIN/BY/KEY 等前置关键
  // 字）放行。只扫提取出的 SQL 字面量（HTML/JSON 字符串不进提取器，无全文件误伤）。
  // 注释纪律同 IS 守卫：勿在注释里写出可被本守卫命中的示例字面量。
  const dqViolations = [];
  for (const item of allSql) {
    const hits = findDoubleQuotedValueLiterals(item.sql);
    if (hits.length) dqViolations.push(`${item.file}:L${item.line}（${hits.join(' ')}）`);
  }
  if (dqViolations.length) {
    console.error('\n==== 双引号字符串字面量守卫失败（2026-12-07）====');
    console.error('PG/dm/金仓把双引号解析为标识符：值位置误写双引号 → 云端报「列不存在」。以下命中：');
    for (const v of dqViolations) console.error(`  ✗ ${v}`);
    console.error('修复范式：字符串值一律单引号（见 chat.js HITL 审批 INSERT / 分支历史查询，2026-12-07）。');
    process.exit(1);
  }
  console.log('双引号字符串字面量守卫（2026-12-07）：0 违规');

  if (unregistered.length) {
    console.error(`\n==== 方言审计门禁失败：${unregistered.length} 项 warning 未登记替代方案 ====`);
    console.error('请在 scripts/dialect-baseline.json 的 alternatives 补充替代说明（或修复该构造后重跑）。');
    process.exit(1);
  }
  console.log('\n==== 方言审计门禁通过：未登记 warning = 0（已登记项均有替代方案）====');
}

main();
