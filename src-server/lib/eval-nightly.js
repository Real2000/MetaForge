/**
 * AI-Q2（M8，2026-11-25）：RAGAS 评测夜跑 + 指标趋势 + 前后对比自动报告
 * AI-R3（M12，2026-12-02）：夜跑转正——观察期台账 + 7 晚自动转周报趋势模式（D-8 分级预算口径）
 *
 * 承接 AI-Q1：RAGAS 四指标基线（type='rag'）在真实模型环境已归档——本模块把它 CI 化：
 *   1. 夜跑（每日 03:00，避开 03:30 备份组时段）：重跑全部 type='rag' 评测集（数据集存
 *      evaluations.dataset，天然「评测集变更自动重跑」）；
 *   2. 趋势：夜跑结果追加落 evaluations（type='rag'，name 原名保留可比性），/api/eval/trend
 *      suite_type=rag 按时间序成四指标趋势线（AI-R3 看板呈现）；
 *   3. 前后对比自动报告：与上一次同库同集的跑分做逐指标 diff，变化超阈值（±5pp）时
 *      notifications 定向平台超管（劣化必报；改善在观察期也报——回归双向可见）；
 *   4. 成本护栏：单夜跑用例总数上限 50（D-8 分级预算口径——RAGAS 裁判走中档模型），
 *      超限截断并在报告标注；0 阻断（单集失败跳过不中断）。
 *
 * AI-R3 转正状态机（台账存 _config 全局 kv 键 eval_nightly_state——config.js 只认 CONFIG_DEFS
 * 注册键，内部状态零打扰；跨重启持久、SQL 可查、无需迁移建表）：
 *   · observe 观察期：每晚实跑；当晚任一集劣化或断夜（停机漏跑）→ 连续干净夜重起；
 *     连续 ≥7 晚零回归 → 自动转 weekly 并一次性通知平台超管（幂等：mode 翻转后不再触发）；
 *   · weekly 周报趋势模式：每 7 天实跑一轮（分级预算收敛 7×），当轮产出「RAG 质量周报」
 *     （逐集四指标 vs 上期 diff + 劣化/改善计数）通知超管并落 op_logs 审计；劣化仍即时告警；
 *   · 部署回填：首载时从 evaluations 的 03:00~03:59 夜跑行（管理员手工重跑几乎不落此窗）
 *     按日回放 diffMetrics 重构台账——机制上线不重置已过的观察期（生产实况：12-01 平台恢复、
 *     12-02 03:18 首夜干净，回填即 streak=1、起算 12-02，与计划表「12-02 重新起算」一致）。
 *
 * 挂载：startOps（03:00 daily 判定基于 dayKey 跨日触发窗口，与备份组同构的 30 分钟轮询）。
 */
'use strict';
const { db, now } = require('../db');
const dal = require('./dal'); // BE-C1 统一查询出口
const { runRagBaseline } = require('./rag-metrics');

const MAX_CASES_PER_NIGHT = 50;   // 成本护栏（D-8：RAGAS 类中档模型夜跑上限）
const DIFF_ALERT_PP = 5;          // 逐指标变化告警阈值（百分点）
const OBS_REQUIRED_NIGHTS = 7;    // AI-R3（D-8）：连续 ≥7 晚零回归后转周报趋势模式
const WEEKLY_INTERVAL_DAYS = 7;   // 周报模式重跑间隔（分级预算：夜跑成本收敛 7×）
const STATE_KEY = 'eval_nightly_state'; // _config 内部键（非 CONFIG_DEFS 注册项，配置 API 不可见）
let _lastRunDay = null;           // dayKey 防重入（同日多次轮询只跑一次）

function dayKeyNow(d = new Date()) {
  try { return d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }); } catch { return ''; }
}

/** 两个 dayKey（YYYY-MM-DD）相差天数（b-a）——断夜判定/周报到期判定共用 */
function dayDiff(a, b) {
  const ta = Date.parse(a), tb = Date.parse(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return NaN;
  return Math.round((tb - ta) / 86400000);
}

/** 取同库同评测名的上一次跑分（趋势对比基准） */
function prevBaseline(kbId, evalName, excludeId) {
  return dal.getq(
    "SELECT id, metrics, score, created_at FROM evaluations WHERE type='rag' AND kb_id=? AND name=? AND id < ? ORDER BY id DESC LIMIT 1",
    [kbId, evalName, excludeId]);
}

/** 逐指标对比：返回 { verdict, diffs:[{metric, prev, cur, diff}] }；null/空值指标不参与对比
 *  （无答案轮 mean4 落 null——Number(null)=0 经典坑须显式拦截，否则无答案轮必误报 ±90pp） */
function diffMetrics(prevMetrics, curMetrics) {
  const KEYS = ['context_precision', 'context_recall', 'answer_relevancy', 'faithfulness'];
  const num = (m, k) => (m && m[k] != null && m[k] !== '' ? Number(m[k]) : NaN);
  const diffs = [];
  let degraded = false;
  for (const k of KEYS) {
    const p = num(prevMetrics, k);
    const c = num(curMetrics, k);
    if (!Number.isFinite(p) || !Number.isFinite(c)) continue; // 任一侧不可评（如无答案轮）跳过
    const d = Math.round((c - p) * 100); // pp
    if (Math.abs(d) >= DIFF_ALERT_PP) diffs.push({ metric: k, prev: p, cur: c, diff_pp: d });
    if (d <= -DIFF_ALERT_PP) degraded = true;
  }
  return { verdict: degraded ? 'degraded' : (diffs.length ? 'improved' : 'stable'), diffs };
}

/** 通知平台超管（与 OPS-2 metrics 同一触达面） */
function notifyAdmins(title, content) {
  try {
    const admins = dal.q('SELECT username FROM users WHERE platform_admin=1');
    for (const u of admins) {
      dal.runq('INSERT INTO notifications (username, title, content, created_at) VALUES (?,?,?,?)',
        [u.username, title, String(content).slice(0, 500), now()]);
    }
  } catch { /* 通知失败不阻断（调度循环容错） */ }
}

function audit(action, detail) {
  try { dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', ['system', action, detail, '', now()]); } catch { /* */ }
}

/* ==================== AI-R3：转正状态机（台账读写/回填/计数/转正/周报） ==================== */

function defaultState() {
  return { mode: 'observe', obs_start: '', clean_streak: 0, last_run_day: '', transitioned_at: '' };
}

function saveState(st) {
  st.updated_at = now();
  dal.runq(`INSERT INTO _config (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    [STATE_KEY, JSON.stringify(st), now()]);
}

/** 当晚（dayKey=created_at 前 10 位）全部集零劣化才计「干净夜」——与运行时 diffMetrics 同口径回放 */
function nightIsClean(rows) {
  for (const r of rows) {
    const prev = prevBaseline(r.kb_id, r.name, r.id);
    if (!prev) continue; // 首跑无基准不判劣化（与运行时一致）
    let pm = null, cm = null;
    try { pm = JSON.parse(prev.metrics || '{}'); } catch { pm = null; }
    try { cm = JSON.parse(r.metrics || '{}'); } catch { cm = null; }
    if (diffMetrics(pm, cm).verdict === 'degraded') return false;
  }
  return true;
}

/** 部署回填：从夜跑行（03:00~03:59 签名）重构台账——从最近夜向前走连续干净夜链 */
function backfillState(st) {
  const rows = dal.q("SELECT id, kb_id, name, metrics, created_at FROM evaluations WHERE type='rag' AND substr(created_at,12,2)='03' ORDER BY id");
  if (!rows.length) return st; // 从未夜跑：观察期从机制首夜起算
  const byDay = new Map();
  for (const r of rows) {
    const day = String(r.created_at).slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }
  const days = [...byDay.keys()].sort();
  let streak = 0, start = '';
  for (let i = days.length - 1; i >= 0; i--) {
    if (!nightIsClean(byDay.get(days[i]))) break; // 最近夜链遇劣化即止
    streak++; start = days[i];
    if (i > 0 && dayDiff(days[i - 1], days[i]) !== 1) break; // 断夜（停机漏跑）：连续性到头
  }
  st.clean_streak = streak;
  st.obs_start = start;
  st.last_run_day = days[days.length - 1];
  return st;
}

function loadState() {
  const row = dal.getq('SELECT value FROM _config WHERE key=?', [STATE_KEY]);
  if (row) { try { return { ...defaultState(), ...JSON.parse(row.value) }; } catch { /* 损坏按未初始化回填 */ } }
  const st = backfillState(defaultState());
  saveState(st);
  return st;
}

/** 观察期计数：连续干净夜累加；断夜（gap>1）或当晚劣化 → 从当晚重起；同日多次实跑不重复计 */
function countNight(st, today, clean) {
  if (st.last_run_day === today) return;
  const gap = st.last_run_day ? dayDiff(st.last_run_day, today) : 1; // 无历史视为连续起点
  if (clean) {
    st.clean_streak = (Number.isFinite(gap) && gap === 1) ? st.clean_streak + 1 : 1;
    st.obs_start = today;
  } else {
    st.clean_streak = 0;
  }
  st.last_run_day = today;
}

/** 转正（幂等）：mode 翻转后永不再触发；当晚不产周报，下个 7 天周期起自动产出 */
function maybeTransition(st, today) {
  if (st.mode !== 'observe' || st.clean_streak < OBS_REQUIRED_NIGHTS) return;
  st.mode = 'weekly';
  st.transitioned_at = now();
  const range = st.obs_start && st.obs_start !== today ? `${st.obs_start}~${today}` : today;
  notifyAdmins('评测夜跑转正（AI-R3）',
    `观察期 ${range} 连续 ${OBS_REQUIRED_NIGHTS} 晚零回归，已按 D-8 分级预算口径转周报趋势模式：` +
    `此后每 ${WEEKLY_INTERVAL_DAYS} 天自动重跑一轮并产出周报；劣化仍即时告警。`);
  audit('评价夜跑转正', `观察期 ${range} 连续 ${OBS_REQUIRED_NIGHTS} 晚零回归 → 周报趋势模式（每 ${WEEKLY_INTERVAL_DAYS} 天重跑）`);
}

function fmtMetric(v) { return v == null || v === '' ? '—' : (+v).toFixed(2); }

/** 周报自动产出：逐集四指标 vs 上期 diff（±5pp）+ 劣化/改善计数；通知超管 + op_logs 审计 */
function weeklyReport(st, today, out) {
  if (!out.sets.length) return;
  const lines = out.sets.map(s => {
    const d = (s.diffs || []).map(x => `${x.metric} ${fmtMetric(x.prev)}→${fmtMetric(x.cur)}（${x.diff_pp > 0 ? '+' : ''}${x.diff_pp}pp）`).join('；');
    const m = ['context_precision', 'context_recall', 'answer_relevancy', 'faithfulness'].map(k => fmtMetric(s.cur && s.cur[k])).join('/');
    const tag = s.verdict === 'stable' ? '平稳' : s.verdict === 'improved' ? '改善' : '劣化';
    return `「${s.name}」四指标 ${m}${d ? `，较上期：${d}` : '（上期无基准）'}——${tag}`;
  });
  const content = `（${today} 周报自动产出）重跑 ${out.runCount} 集：${lines.join('；')}。本期劣化 ${out.degradedCount} 集、改善 ${out.improvedCount} 集。`;
  notifyAdmins('RAG 质量周报', content);
  audit('评价周报', `${today} 周报：重跑 ${out.runCount} 集，劣化 ${out.degradedCount}、改善 ${out.improvedCount}（每 ${WEEKLY_INTERVAL_DAYS} 天自动产出）`);
}

/* ==================== 夜跑主体 ==================== */

/** 全集重跑 + 逐集对比（幂等集选取：每 kb_id+name 取最新行——防趋势产物行被复制重跑的指数雪崩） */
async function runAllSets(st) {
  const evals = dal.q(
    "SELECT e.id, e.kb_id, e.name, e.dataset FROM evaluations e JOIN (SELECT MAX(id) mid FROM evaluations WHERE type='rag' GROUP BY kb_id, name) g ON e.id = g.mid ORDER BY e.id");
  if (!evals.length) return { ok: true, skipped: true, msg: '无 rag 评测集', runCount: 0, degradedCount: 0, improvedCount: 0, truncated: false, sets: [], total: 0 };
  let casesBudget = MAX_CASES_PER_NIGHT;
  let runCount = 0, degradedCount = 0, improvedCount = 0, truncated = false;
  const sets = [];
  for (const ev of evals) {
    if (casesBudget <= 0) { truncated = true; break; }
    let cases = [];
    try { cases = JSON.parse(ev.dataset || '[]'); } catch { continue; /* 数据集损坏跳过 */ }
    const slice = cases.slice(0, casesBudget);
    if (!slice.length) continue;
    if (slice.length < cases.length) truncated = true; // 集内截断也要标注——末集用尽预算时漏标会让报告低估护栏影响
    casesBudget -= slice.length;
    try {
      // name 保持原名（趋势可比）；runner 内部 INSERT 新行 → 趋势天然追加
      const r = await runRagBaseline({ kbId: ev.kb_id, cases: slice, name: ev.name, topN: 5 });
      if (!r || !r.ok) continue;
      runCount++;
      const prev = prevBaseline(ev.kb_id, ev.name, r.id);
      let prevMetrics = null;
      try { prevMetrics = prev ? JSON.parse(prev.metrics || '{}') : null; } catch { prevMetrics = null; }
      const { verdict, diffs } = diffMetrics(prevMetrics, r.metrics);
      sets.push({ name: ev.name, verdict, diffs, cur: r.metrics, prev: prevMetrics });
      if (verdict === 'degraded') {
        degradedCount++;
        notifyAdmins('RAG 质量回归告警',
          `评测「${ev.name}」指标较上次回归：${diffs.map(d => `${d.metric} ${d.prev}→${d.cur}（${d.diff_pp}pp）`).join('；')}（${dayKeyNow()} 夜跑自动报告）`);
      } else if (verdict === 'improved') {
        improvedCount++;
        if (st.mode === 'observe') { // 周报模式下改善并入周报（降噪），观察期保持双向即时可见
          notifyAdmins('RAG 质量改善',
            `评测「${ev.name}」指标改善：${diffs.map(d => `${d.metric} ${d.prev}→${d.cur}（+${d.diff_pp}pp）`).join('；')}（${dayKeyNow()} 夜跑自动报告）`);
        }
      }
    } catch (e) {
      console.error(`[eval-nightly] 评测集#${ev.id}「${ev.name}」夜跑失败：`, e.message);
    }
  }
  return { ok: true, runCount, degradedCount, improvedCount, truncated, sets, total: evals.length };
}

/** 夜跑主体：模式感知（observe 每晚 / weekly 每 7 天）+ 台账/转正/周报（幂等：dayKey 防重入） */
async function runRagNightly() {
  const today = dayKeyNow();
  if (_lastRunDay === today) return { ok: true, skipped: true, msg: '今日已跑' };
  const st = loadState();
  if (st.mode === 'weekly' && st.last_run_day) {
    const gap = dayDiff(st.last_run_day, today);
    if (Number.isFinite(gap) && gap < WEEKLY_INTERVAL_DAYS) {
      _lastRunDay = today; // 同日防重入照旧生效（跨重启重复轮询零成本）
      return { ok: true, skipped: true, msg: `周报模式：距上次夜跑 ${gap} 天未满 ${WEEKLY_INTERVAL_DAYS} 天，本轮跳过` };
    }
  }
  _lastRunDay = today;
  const out = await runAllSets(st);
  if (out.runCount > 0) countNight(st, today, out.degradedCount === 0);
  if (st.mode === 'weekly') weeklyReport(st, today, out); // 本夜以周报模式执行才产出（转正当晚不发）
  maybeTransition(st, today);
  saveState(st);
  if (!out.skipped) {
    const msg = `RAGAS 夜跑完成：${out.runCount}/${out.total} 集${out.truncated ? '（成本护栏截断）' : ''}，指标回归 ${out.degradedCount} 集`;
    console.log(`[ops][eval-nightly] ${msg}`);
    audit('评价夜跑', msg);
  }
  return out;
}

/* ==================== AI-R3：看板数据出口 ==================== */

/** 夜跑状态（观察期进度/周报模式）——/api/eval/nightly-status 消费，后台横幅呈现 */
function getNightlyStatus() {
  const st = loadState();
  return {
    mode: st.mode, obs_start: st.obs_start, clean_streak: st.clean_streak,
    required_nights: OBS_REQUIRED_NIGHTS, weekly_interval_days: WEEKLY_INTERVAL_DAYS,
    last_run_day: st.last_run_day, transitioned_at: st.transitioned_at,
  };
}

/** RAG 四指标趋势（/api/eval/trend suite_type=rag）：时间正序全量点 + 逐点 verdict + 首末净变化摘要 */
function ragTrend({ suite, kbId, limit = 60 } = {}) {
  const name = String(suite || '').trim();
  if (!name) return { suite: '', suite_type: 'rag', count: 0, points: [], summary: null };
  const args = [name];
  let kbFilter = '';
  const kid = Number(kbId);
  if (Number.isInteger(kid) && kid > 0) { kbFilter = ' AND kb_id=?'; args.push(kid); }
  const rows = dal.q(
    `SELECT id, kb_id, name, score, metrics, created_at FROM evaluations WHERE type='rag' AND name=?${kbFilter} ORDER BY id ASC LIMIT ?`,
    [...args, Math.min(Math.max(Number(limit) || 60, 1), 200)]);
  const points = [];
  let prev = null;
  for (const r of rows) {
    let m = null;
    try { m = JSON.parse(r.metrics || 'null'); } catch { m = null; }
    const judged = prev ? diffMetrics(prev, m) : { verdict: 'first', diffs: [] };
    points.push({
      id: r.id, kb_id: r.kb_id, created_at: r.created_at, label: String(r.created_at || '').slice(0, 10),
      score: r.score ?? null, metrics: m || {}, verdict: judged.verdict, diffs: judged.diffs,
    });
    prev = m;
  }
  const KEYS = ['context_precision', 'context_recall', 'answer_relevancy', 'faithfulness'];
  const num = (m, k) => (m && m[k] != null && m[k] !== '' && Number.isFinite(+m[k]) ? +m[k] : NaN);
  const first = points[0] || null, last = points[points.length - 1] || null;
  const net_pp = {};
  for (const k of KEYS) {
    net_pp[k] = first && last && Number.isFinite(num(first.metrics, k)) && Number.isFinite(num(last.metrics, k))
      ? Math.round((num(last.metrics, k) - num(first.metrics, k)) * 100) : null;
  }
  const summary = points.length ? {
    first: { id: first.id, created_at: first.created_at, metrics: first.metrics },
    last: { id: last.id, created_at: last.created_at, metrics: last.metrics },
    net_pp,
    degraded_points: points.filter(p => p.verdict === 'degraded').length,
    improved_points: points.filter(p => p.verdict === 'improved').length,
  } : null;
  return { suite: name, suite_type: 'rag', count: points.length, points, summary };
}

module.exports = {
  runRagNightly, diffMetrics, prevBaseline, getNightlyStatus, ragTrend,
  __constants: { MAX_CASES_PER_NIGHT, DIFF_ALERT_PP, OBS_REQUIRED_NIGHTS, WEEKLY_INTERVAL_DAYS },
  __resetDay: () => { _lastRunDay = null; },
};
