/** 安全合规：词库分类 / 敏感词 CRUD / 拦截统计 / 导入导出 */
const express = require('express');
const dal = require('../lib/dal'); // BE-C1 统一查询出口（方言翻译，租户收敛见 tenantWhere）
const { db, now } = require('../db');
const { auth, adminOnly } = require('../lib/auth');
const { parseLimit } = require('../lib/pagination'); // P1-3 2026-11-04：limit 容错统一解析
const { buildUpsert } = require('../lib/upsert'); // XC-2 跨方言 upsert（sqlite/kingbase/dm MERGE）

const router = express.Router();
router.use(auth, adminOnly);

router.get('/categories', (req, res) => {
  const rows = dal.q(`
    SELECT c.*, (SELECT COUNT(*) FROM words w WHERE w.category_id=c.id) AS word_count
    FROM word_categories c ORDER BY c.id`);
  res.json({ code: 0, data: rows });
});
router.post('/categories', (req, res) => {
  const name = ((req.body || {}).name || '').trim();
  if (!name) return res.json({ code: 400, msg: '分类名称不能为空' });
  dal.runq('INSERT INTO word_categories (name) VALUES (?)', [name]);
  res.json({ code: 0, msg: '已创建' });
});
router.put('/categories/:id', (req, res) => {
  const name = ((req.body || {}).name || '').trim();
  if (!name) return res.json({ code: 400, msg: '分类名称不能为空' });
  dal.runq('UPDATE word_categories SET name=? WHERE id=?', [name, req.params.id]);
  res.json({ code: 0, msg: '已保存' });
});
router.delete('/categories/:id', (req, res) => {
  const used = dal.getq('SELECT COUNT(*) c FROM words WHERE category_id=?', [req.params.id]).c;
  if (used) return res.json({ code: 400, msg: `分类下还有 ${used} 个词汇，请先移除` });
  dal.runq('DELETE FROM word_categories WHERE id=?', [req.params.id]);
  res.json({ code: 0, msg: '已删除' });
});

router.get('/words', (req, res) => {
  const { category_id, keyword } = req.query;
  let sql = `SELECT w.*, c.name AS category FROM words w LEFT JOIN word_categories c ON c.id=w.category_id WHERE 1=1`;
  const args = [];
  if (category_id) { sql += ' AND w.category_id=?'; args.push(category_id); }
  if (keyword) { sql += ' AND w.word LIKE ?'; args.push(`%${keyword}%`); }
  sql += ' ORDER BY w.id DESC LIMIT 500';
  res.json({ code: 0, data: dal.q(sql, [...args]) });
});

router.post('/words', (req, res) => {
  const { word, category_id, input_block, output_block } = req.body || {};
  if (!word?.trim()) return res.json({ code: 400, msg: '词汇不能为空' });
  const exists = dal.getq('SELECT id FROM words WHERE word=?', [word.trim()]);
  if (exists) return res.json({ code: 400, msg: '词汇已存在' });
  dal.runq(`INSERT INTO words (category_id,word,input_block,output_block,hit_count,created_at) VALUES (?,?,?,?,0,datetime('now','localtime'))`, [category_id || null, word.trim(), input_block ? 1 : 0, output_block ? 1 : 0]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '新增敏感词', word.trim(), req.ip, now()]);
  res.json({ code: 0, msg: '已添加' });
});

router.post('/words/batch', (req, res) => {
  // 批量导入：纯文本，每行一个词
  const { text, category_id, input_block, output_block } = req.body || {};
  if (!text?.trim()) return res.json({ code: 400, msg: '请粘贴词汇内容（每行一个）' });
  const words = [...new Set(text.split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
  // XC-2（2026-11-25）：INSERT OR IGNORE → 跨方言 upsert。words 表无唯一约束（前置 word 查重
  // 为主体）：sqlite 侧 OR IGNORE 从不触发（现状零变）；dm 侧 MERGE ON word 为并发窗口原子兑底；
  // hit_count/created_at 参数化（消除内嵌字面量与方言专有 datetime）
  const INS_WORD_SQL = buildUpsert({
    table: 'words', keys: ['word'],
    columns: ['category_id', 'word', 'input_block', 'output_block', 'hit_count', 'created_at'],
  });
  let n = 0;
  words.forEach(w => { if (!dal.getq('SELECT id FROM words WHERE word=?', [w])) { dal.runq(INS_WORD_SQL, [category_id || null, w, input_block ? 1 : 0, output_block ? 1 : 0, 0, now()]); n++; } });
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '批量导入敏感词', `${n} 个词汇`, req.ip, now()]);
  res.json({ code: 0, data: { added: n, total: words.length } });
});

router.put('/words/:id', (req, res) => {
  const old = dal.getq('SELECT * FROM words WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '词汇不存在' });
  const { word, category_id, input_block, output_block } = req.body || {};
  dal.runq('UPDATE words SET word=?,category_id=?,input_block=?,output_block=? WHERE id=?', [word || old.word, category_id ?? old.category_id, input_block ? 1 : 0, output_block ? 1 : 0, old.id]);
  res.json({ code: 0, msg: '已保存' });
});

router.delete('/words/:id', (req, res) => {
  dal.runq('DELETE FROM words WHERE id=?', [req.params.id]);
  res.json({ code: 0, msg: '已删除' });
});

// 导出（纯文本，每行 词|分类|输入拦截|输出拦截|命中数）
router.get('/export', (req, res) => {
  const rows = dal.q('SELECT w.*, c.name AS category FROM words w LEFT JOIN word_categories c ON c.id=w.category_id ORDER BY w.id');
  const lines = ['词汇\t分类\t输入拦截\t输出拦截\t命中次数', ...rows.map(r => [r.word, r.category || '-', r.input_block ? '开' : '关', r.output_block ? '开' : '关', r.hit_count].join('\t'))];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename=words-${Date.now()}.csv`);
  res.send('\uFEFF' + lines.join('\n'));
});

// 拦截统计
router.get('/stats', (req, res) => {
  const total = dal.getq('SELECT COUNT(*) c FROM words').c;
  const inputOn = dal.getq('SELECT COUNT(*) c FROM words WHERE input_block=1').c;
  const outputOn = dal.getq('SELECT COUNT(*) c FROM words WHERE output_block=1').c;
  const hits = dal.getq('SELECT COALESCE(SUM(hit_count),0) c FROM words').c;
  const top = dal.q('SELECT word, hit_count FROM words ORDER BY hit_count DESC LIMIT 10');
  res.json({ code: 0, data: { total, inputOn, outputOn, hits, top } });
});

// PII / 注入安全事件统计（P2 安全合规增强）
router.get('/events', (req, res) => {
  // P1-3 分页容错 2026-11-04：limit 负数（SQLite 负 LIMIT=无限制→全量返回）回落默认 50，上限 200 不变
  const limit = parseLimit(req, { def: 50, max: 200 });
  const type = req.query.type;
  const rows = type
    ? dal.q('SELECT * FROM security_events WHERE type=? ORDER BY id DESC LIMIT ?', [type, limit])
    : dal.q('SELECT * FROM security_events ORDER BY id DESC LIMIT ?', [limit]);
  const byType = dal.q('SELECT type, COUNT(*) c FROM security_events GROUP BY type');
  res.json({ code: 0, data: { rows, byType } });
});

// ================== P0 安全增强（2026-12-09 对标 KYMO 补齐） ==================
const { ipRegion } = require('../lib/ip-region');

// P0-1 登录风控：最近登录失败记录 + IP 归属地（离线解析，V1 运营商/大区级）
router.get('/login-risk', (req, res) => {
  const rows = dal.q('SELECT id, username, ip, attempts, last_attempt, locked_until, created_at FROM login_attempts ORDER BY id DESC LIMIT 50');
  res.json({ code: 0, data: rows.map(r => ({ ...r, region: ipRegion(r.ip) })) });
});

// P0-2 风险事件时间线：聚合四路数据（安全事件 + 审计风险操作 + 登录失败）按时间倒序
router.get('/risk-timeline', (req, res) => {
  const limit = parseLimit(req, { def: 100, max: 500 });
  // UNION 统一为 {time, type, severity, source, detail}；op_logs 只取风险类操作
  const rows = dal.q(`SELECT created_at AS time, type, 'high' AS severity, source, detail FROM security_events
    UNION ALL
    SELECT created_at, action, 'mid' AS severity, '审计' AS source, detail FROM op_logs
      WHERE action IN ('登录失败','删除用户','删除智能体','修改分类','批量导入敏感词','重置密码')
    UNION ALL
    SELECT last_attempt, '登录失败', CASE WHEN locked_until IS NOT NULL THEN 'high' ELSE 'mid' END, '登录风控', username || ' 失败 ' || attempts || ' 次' FROM login_attempts
    ORDER BY time DESC LIMIT ?`, [limit]);
  res.json({ code: 0, data: rows });
});

// P0-3 合规报告：区间聚合统计 + 哈希链自检；format=csv 导出附件
router.get('/compliance-report', (req, res) => {
  const from = String(req.query.from || '').slice(0, 10);
  const to = String(req.query.to || '').slice(0, 10);
  const fmt = req.query.format === 'csv' ? 'csv' : 'json';
  // 参数化区间（防注入）：缺省不限日期
  const cond = from || to ? ` AND substr(created_at,1,10) BETWEEN ? AND ?` : '';
  const args = from || to ? [from || '0000-00-00', to || '9999-99-99'] : [];
  const auditTotal = dal.getq(`SELECT COUNT(*) c FROM op_logs WHERE 1=1 ${cond}`, args).c;
  const auditByAction = dal.q(`SELECT action, COUNT(*) c FROM op_logs WHERE 1=1 ${cond} GROUP BY action ORDER BY c DESC`, args);
  const wordHits = dal.getq(`SELECT COALESCE(SUM(hit_count),0) c FROM words`).c;
  const secEvents = dal.q(`SELECT type, COUNT(*) c FROM security_events WHERE 1=1 ${cond} GROUP BY type`, args);
  const loginFails = dal.getq(`SELECT COUNT(*) c FROM login_attempts WHERE 1=1 ${cond}`, args).c;
  // 哈希链自检（SEC-11）：抽查链连续性——prev_hash 与前一行 record_hash 一致即通过
  let chainOk = null, chainChecked = 0;
  try {
    const chain = dal.q('SELECT id, prev_hash, record_hash FROM op_logs WHERE record_hash != "" ORDER BY id LIMIT 500');
    chainChecked = chain.length;
    let broken = 0, prev = '';
    for (const r of chain) { if (r.prev_hash !== prev) broken++; prev = r.record_hash; }
    chainOk = chainChecked > 0 && broken === 0;
  } catch { chainOk = null; }
  const summary = { range: [from || '全部', to || '至今'], auditTotal, auditByAction: auditByAction.slice(0, 15), wordHits, secEvents, loginFails, hashChain: { checked: chainChecked, ok: chainOk } };
  if (fmt === 'csv') {
    const lines = ['类型,数量', ...auditByAction.map(r => `${r.action},${r.c}`), '', `敏感词总命中,${wordHits}`, '', '安全事件类型,数量', ...secEvents.map(r => `${r.type},${r.c}`), '', `登录失败次数,${loginFails}`, '', `哈希链自检(抽查${chainChecked}条),${chainOk === null ? '不可用' : (chainOk ? '通过' : '断链')}`];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=compliance-report-${Date.now()}.csv`);
    return res.send('\uFEFF' + lines.join('\n'));
  }
  res.json({ code: 0, data: summary });
});

module.exports = router;
