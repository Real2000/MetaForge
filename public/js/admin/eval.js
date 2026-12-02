/** D3-4 评测体系（后台）— 发布基线（任务成功率/步数/人工干预率）+ SWE-bench-lite 接入
 *  - 指标：各套件最新基线达标状态（成功率 ≥ 70% / 干预率 ≤ 20%）+ 回退数
 *  - 采集基线：选择套件，可用「实测用例 JSON / 既有评测集 / 智能体遥测」三种数据源
 *  - 基线列表：每次与同套件上一条对比（成功率↑/步数↓/干预率↓ = 无回退）
 *  - 发布关联：canvas 智能体每次发布的版本 → 关联基线
 *  - AI-R3（2026-12-02）：夜跑观察期/周报模式状态横幅（/eval/nightly-status）
 *    + RAG 四指标趋势看板（/eval/trend suite_type=rag，夜跑/周报自动追加趋势点）
 *  内核 src-server/lib/eval-suite.js + src-server/lib/eval-nightly.js
 */
import { api } from '../api.js';
import { esc, toast, confirmBox, modal } from '../ui.js';
import { t } from '../i18n.js';

export async function render(box) {
  box.innerHTML = `
  <div class="page-head"><h2>🧪 ${t('评测体系')}</h2>
    <span class="sub" style="color:var(--text-3);font-size:13px">${t('发布基线（任务成功率 / 步数 / 人工干预率）+ SWE-bench-lite 接入；每次发布有可对比基线')}</span>
  </div>
  <div class="card" style="padding:22px;margin-bottom:16px">
    <h3 style="margin-bottom:12px">📈 ${t('指标总览')} <span class="sub">${t('验收线：成功率 ≥ 70%、干预率 ≤ 20%')}</span></h3>
    <div id="evMetrics">${t('加载中…')}</div>
  </div>
  <div class="card" style="padding:22px;margin-bottom:16px">
    <h3 style="margin-bottom:4px">🎯 ${t('RAG 质量基线')} <span class="sub">${t('检索 → 生成 → RAGAS 四指标（上下文精确率 / 上下文召回率 / 答案相关性 / 答案忠实度）')}</span></h3>
    <div style="font-size:12px;color:var(--text-3);margin-bottom:12px">${t('复用知识库评测集逐条走完整 RAG 链路并按四指标打分；同一评测集重跑即得库变更前后的量化对比（M4 AI-03）。答案侧指标需已配置模型供应商，未配置时仅产出检索侧指标。')}</div>
    <div id="ragNightly" style="margin:0 0 12px 0"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <select class="input" id="ragKb" style="width:220px"><option value="">${t('加载中…')}</option></select>
      <select class="input" id="ragEval" style="width:220px"><option value="">${t('选择该库的评测集')}</option></select>
      <input class="input" id="ragTopN" type="number" min="1" max="20" value="5" style="width:90px" title="${t('检索 Top-N（送检片段数）')}">
      <button class="btn primary sm" id="ragRun">${t('运行 RAG 基线')}</button>
    </div>
    <div id="ragOut" style="margin-top:12px"></div>
    <div style="margin-top:16px;font-size:13px;font-weight:600">🗂 ${t('历史 RAG 基线')}</div>
    <div id="ragHistory" style="margin-top:8px">${t('加载中…')}</div>
  </div>
  <div class="card" style="padding:22px;margin-bottom:16px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px">
      <h3>📉 ${t('RAG 四指标趋势')} <span class="sub">${t('夜跑/周报自动追加；逐点与上次对比（±5pp 口径），劣化点标红')}</span></h3>
      <div style="display:flex;gap:6px">
        <select class="input" id="ragTrendSuite" style="width:230px"><option value="">${t('加载中…')}</option></select>
        <button class="btn sm" id="ragTrendLoad">${t('查看趋势')}</button>
      </div>
    </div>
    <div id="ragTrend"><div style="padding:14px;text-align:center;color:var(--text-3);font-size:13px">${t('选择 RAG 评测集查看四指标走势（夜跑观察期/周报模式自动追加趋势点）')}</div></div>
  </div>
  <div class="card" style="padding:22px;margin-bottom:16px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px">
      <h3>📈 ${t('多版本趋势')} <span class="sub">${t('同一套件按版本序列，标注回退点与显著性')}</span></h3>
      <div style="display:flex;gap:6px">
        <select class="input" id="evTrendSuite" style="width:230px"><option value="">${t('加载中…')}</option></select>
        <select class="input" id="evTrendAxis" style="width:110px"><option value="version">${t('版本轴')}</option><option value="time">${t('时间轴')}</option></select>
        <button class="btn sm" id="evTrendLoad">${t('查看趋势')}</button>
      </div>
    </div>
    <div id="evTrend"><div style="padding:14px;text-align:center;color:var(--text-3);font-size:13px">${t('选择套件查看多版本三指标走势（成功率 / 步数 / 干预率）与统计显著性')}</div></div>
  </div>
  <div class="grid-2">
    <div class="card" style="padding:22px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3>🧷 ${t('采集发布基线')}</h3>
        <button class="btn sm" id="evImport">${t('SWE-bench-lite 导入')}</button>
        <button class="btn sm" id="evRunner">${t('外部 runner 执行')}</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <label style="font-size:12px;color:var(--text-3)">${t('套件（选内置模板或既有评测集）')}
          <select class="input" id="evSuite"><option value="">${t('加载中…')}</option></select></label>
        <label style="font-size:12px;color:var(--text-3)">${t('发布标签（可选）')}<input class="input" id="evLabel" placeholder="${t('例如：客服助手 v3 发布')}"></label>
        <label style="font-size:12px;color:var(--text-3)">${t('数据源')}
          <select class="input" id="evSrc">
            <option value="telemetry">${t('智能体遥测（成功率/步数/干预率取自真实对话）')}</option>
            <option value="cases">${t('实测用例 JSON（[{id,score,steps,intervened}]）')}</option>
          </select></label>
        <input class="input" id="evAgent" placeholder="${t('智能体 ID（遥测数据源必填）')}">
        <textarea class="input" id="evCases" rows="3" style="font-family:monospace;font-size:12px;display:none" placeholder='[{"id":"q1","score":1,"steps":3},{"id":"q2","score":0,"steps":7,"intervened":true}]'></textarea>
        <div><button class="btn primary sm" id="evRun">${t('采集并对比')}</button></div>
      </div>
      <div id="evOut" style="margin-top:10px;font-size:12px"></div>
    </div>
    <div class="card" style="padding:22px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3>📚 ${t('发布历史关联基线')}</h3>
        <div style="display:flex;gap:6px"><input class="input" id="evRelAgent" placeholder="${t('智能体 ID')}" style="width:110px"><button class="btn sm" id="evRelLoad">${t('查看')}</button></div>
      </div>
      <div id="evReleases"><div style="padding:14px;text-align:center;color:var(--text-3);font-size:13px">${t('输入智能体 ID 查看每次发布对应的基线')}</div></div>
    </div>
  </div>
  <div class="card" style="padding:22px;margin-top:16px">
    <h3 style="margin-bottom:12px">📋 ${t('基线记录')} <span class="sub">${t('每条与同套件上一条对比')}</span></h3>
    <div id="evList">${t('加载中…')}</div>
  </div>`;

  const color = (ok) => ok === true ? 'var(--ok,#16a34a)' : ok === false ? 'var(--danger,#dc2626)' : 'var(--text-3)';
  function metricCard(label, value, target, ok) {
    return `<div style="flex:1;min-width:150px;padding:16px;border:1px solid var(--line,#e5e7eb);border-radius:12px;background:var(--bg-2,#fafbfc)">
      <div style="font-size:12px;color:var(--text-3)">${esc(label)}</div>
      <div style="font-size:26px;font-weight:700;color:${color(ok)};margin:6px 0">${value == null ? '—' : value}</div>
      <div style="font-size:12px;color:${color(ok)}">${ok === true ? '✓ ' + t('达标') : ok === false ? '✗ ' + t('未达标') : ''} <span style="color:var(--text-3)">${esc(target)}</span></div>
    </div>`;
  }

  async function loadMetrics() {
    const el = box.querySelector('#evMetrics');
    try {
      const d = (await api('/eval/metrics')).data || {};
      const latest = (d.suites || [])[0];
      const m = latest ? latest.metrics : null;
      el.innerHTML = `<div style="display:flex;gap:12px;flex-wrap:wrap">
        ${metricCard(t('任务成功率'), m ? m.successRate + '%' : null, `${t('目标 ≥ 70%')}`, m ? m.meetsSuccess : null)}
        ${metricCard(t('平均步数'), m ? m.avgSteps : null, `${t('参考（越低越好）')}`)}
        ${metricCard(t('人工干预率'), m ? m.interventionRate + '%' : null, `${t('目标 ≤ 20%')}`, m ? m.meetsIntervention : null)}
        ${metricCard(t('套件 / 回退'), `${d.suiteCount || 0} / ${d.regressions || 0}`, `${t('基线总数')} ${d.total || 0}`, (d.regressions || 0) === 0)}
      </div>${latest ? `<div style="margin-top:8px;font-size:12px;color:var(--text-3)">${t('最新套件')}：${esc(latest.suite)} · ${esc(latest.label || '')}</div>` : ''}`;
    } catch (e) { el.innerHTML = `<div style="color:var(--danger,#dc2626)">${esc(e.message)}</div>`; }
  }

  async function loadSuites() {
    const sel = box.querySelector('#evSuite');
    try {
      const list = (await api('/eval/suites')).data.suites || [];
      sel.innerHTML = list.map(s =>
        `<option value="${esc(s.name)}" data-type="${esc(s.suite_type)}" data-ref="${s.ref_id != null ? s.ref_id : ''}" data-ev="${s.evaluation_id != null ? s.evaluation_id : ''}">${esc(s.label || s.name)}${s.builtin ? ' · ' + t('内置') : ''}</option>`).join('');
    } catch (e) { sel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  }

  function diffTag(d) {
    if (!d || d.prev == null) return `<span class="tag gray">${t('首次')}</span>`;
    if (d.trend === 'up') return `<span class="tag ${d.lowerBetter ? 'red' : 'green'}">↑ ${d.delta > 0 ? '+' : ''}${d.delta}</span>`;
    if (d.trend === 'down') return `<span class="tag ${d.lowerBetter ? 'green' : 'red'}">↓ ${d.delta}</span>`;
    return `<span class="tag gray">${t('持平')}</span>`;
  }

  // 显著性徽标（两比例 z 检验 / Fisher 精确检验结论）
  function sigBadge(sig) {
    if (!sig || sig.first) return `<span class="tag gray">${t('首次')}</span>`;
    const map = {
      improved: ['green', t('显著提升')], regressed: ['red', t('显著回退')],
      no_change: ['gray', t('变化不显著')], insufficient: ['orange', t('样本不足')],
    };
    const m = map[sig.verdict] || ['gray', sig.verdict];
    const sr = sig.successRate || {};
    const mm = sr.method === 'fisher' ? t('Fisher 精确检验') : t('两比例 z 检验');
    const pv = sr.p != null ? ` p=${sr.p}` : '';
    return `<span class="tag ${m[0]}" title="${mm}${pv}">${m[1]}</span>`;
  }

  // 零依赖手绘 SVG 折线：成功率（绿）/ 干预率（橙）+ Wilson 95% 置信带；回退点标红、显著变化点加环
  function trendSvg(points, axis) {
    const W = 660, H = 220, padL = 36, padR = 16, padT = 16, padB = 30;
    const iw = W - padL - padR, ih = H - padT - padB, n = points.length;
    const X = (i) => {
      if (n === 1) return padL + iw / 2;
      if (axis === 'time') {
        const ts = points.map(p => Date.parse(String(p.created_at || '').replace(' ', 'T')) || 0);
        const tmin = Math.min(...ts), tmax = Math.max(...ts);
        if (tmax <= tmin) return padL + iw / 2;
        return padL + iw * (ts[i] - tmin) / (tmax - tmin);
      }
      return padL + iw * i / (n - 1);
    };
    const Y = (v) => padT + ih * (1 - Math.max(0, Math.min(100, v)) / 100);
    const sr = points.map(p => p.metrics.successRate);
    const ir = points.map(p => p.metrics.interventionRate);
    const ciBand = (lo, hi, fill) => {
      const top = hi.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
      const bot = lo.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).reverse().join(' ');
      return `<polygon points="${top} ${bot}" fill="${fill}" stroke="none"/>`;
    };
    const srLo = points.map(p => (p.ci && p.ci.successRate ? p.ci.successRate.low : p.metrics.successRate));
    const srHi = points.map(p => (p.ci && p.ci.successRate ? p.ci.successRate.high : p.metrics.successRate));
    const irLo = points.map(p => (p.ci && p.ci.interventionRate ? p.ci.interventionRate.low : p.metrics.interventionRate));
    const irHi = points.map(p => (p.ci && p.ci.interventionRate ? p.ci.interventionRate.high : p.metrics.interventionRate));
    const bands = ciBand(irLo, irHi, 'rgba(245,158,11,0.10)') + ciBand(srLo, srHi, 'rgba(22,163,74,0.14)');
    const line = (arr, color) => `<polyline fill="none" stroke="${color}" stroke-width="2" points="${arr.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}"/>`;
    const dots = (arr, color, isSr) => arr.map((v, i) => {
      const p = points[i];
      const reg = isSr && p.verdict && !p.verdict.first && !p.verdict.ok;
      const sv = p.significance && p.significance.verdict;
      const r = reg ? 5 : 3.5;
      const fill = reg ? 'var(--danger,#dc2626)' : color;
      const ring = (sv === 'improved' || sv === 'regressed')
        ? `<circle cx="${X(i)}" cy="${Y(v)}" r="${r + 3}" fill="none" stroke="${sv === 'improved' ? '#16a34a' : '#dc2626'}" stroke-width="1.5" opacity="0.55"/>` : '';
      return ring + `<circle cx="${X(i)}" cy="${Y(v)}" r="${r}" fill="${fill}"><title>${esc(p.label || ('#' + p.id))}: ${v}</title></circle>`;
    }).join('');
    const grid = [0, 25, 50, 75, 100].map(g => `<line x1="${padL}" y1="${Y(g)}" x2="${W - padR}" y2="${Y(g)}" stroke="var(--line,#eee)" stroke-width="1"/><text x="${padL - 6}" y="${Y(g) + 4}" font-size="10" fill="var(--text-3)" text-anchor="end">${g}</text>`).join('');
    const xl = points.map((p, i) => `<text x="${X(i)}" y="${H - 8}" font-size="10" fill="var(--text-3)" text-anchor="middle">${esc((p.label || ('#' + p.id)).slice(0, 9))}</text>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-width:${W}px" role="img">${grid}${bands}${xl}${line(sr, 'var(--ok,#16a34a)')}${line(ir, '#f59e0b')}${dots(ir, '#f59e0b', false)}${dots(sr, 'var(--ok,#16a34a)', true)}</svg>
      <div style="font-size:12px;color:var(--text-3);margin-top:4px"><span style="color:var(--ok,#16a34a)">━</span> ${t('任务成功率')} &nbsp; <span style="color:#f59e0b">━</span> ${t('人工干预率')} &nbsp; <span style="display:inline-block;width:10px;height:10px;background:rgba(22,163,74,0.18);vertical-align:middle"></span> ${t('95% 置信带')} &nbsp; <span style="color:var(--danger,#dc2626)">●</span> ${t('回退点')} &nbsp; ◯ ${t('显著变化点')}${axis === 'time' ? ` &nbsp; ⏱ ${t('时间轴')}` : ''}</div>`;
  }

  async function loadTrendSuites() {
    const sel = box.querySelector('#evTrendSuite');
    try {
      const list = (await api('/eval/suites')).data.suites || [];
      sel.innerHTML = list.map(s =>
        `<option value="${esc(s.name)}" data-type="${esc(s.suite_type)}">${esc(s.label || s.name)}${s.builtin ? ' · ' + t('内置') : ''}</option>`).join('');
    } catch (e) { sel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  }

  async function renderTrend() {
    const sel = box.querySelector('#evTrendSuite');
    const el = box.querySelector('#evTrend');
    const suite = sel.value; const opt = sel.selectedOptions[0];
    if (!suite) { toast(t('请选择套件'), 'err'); return; }
    el.innerHTML = `<span style="color:var(--text-3)">${t('加载中…')}</span>`;
    try {
      const d = (await api(`/eval/trend?suite=${encodeURIComponent(suite)}&suite_type=${encodeURIComponent(opt?.dataset.type || '')}`)).data;
      const pts = d.points || [];
      if (!pts.length) { el.innerHTML = `<div style="padding:16px;text-align:center;color:var(--text-3);font-size:13px">${t('该套件暂无基线——采集或发布后即可查看趋势')}</div>`; return; }
      const s = d.summary || {};
      const axis = box.querySelector('#evTrendAxis').value || 'version';
      const dirTag = s.direction === 'up' ? `<span class="tag green">↑ +${s.netSuccess}pp</span>`
        : s.direction === 'down' ? `<span class="tag red">↓ ${s.netSuccess}pp</span>` : `<span class="tag gray">${t('持平')}</span>`;
      el.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;font-size:12px;margin-bottom:10px">
          <span class="tag blue">${pts.length} ${t('个版本')}</span>${dirTag}
          <span class="tag gray">${t('回退')} ${s.regressions || 0}</span>
          <span class="tag red">${t('显著回退')} ${s.significantRegressions || 0}</span>
          <span class="tag green">${t('显著提升')} ${s.significantImprovements || 0}</span>
          <span class="tag gray">${t('干预率净变化')} ${s.netIntervention > 0 ? '+' : ''}${s.netIntervention}pp</span>
          <span class="tag gray">${d.ciLevel || 95}% ${t('置信带')}</span>
        </div>${trendSvg(pts, axis)}
        <div style="margin-top:10px;display:flex;flex-direction:column;gap:5px">
          ${pts.map(p => `<div style="font-size:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <b style="min-width:90px">${esc(p.label || ('#' + p.id))}</b>
            <span style="color:var(--text-3)">${t('成功率')} ${p.metrics.successRate}%${p.ci && p.ci.successRate ? ` [${p.ci.successRate.low}~${p.ci.successRate.high}]` : ''} · ${t('步数')} ${p.metrics.avgSteps} · ${t('干预率')} ${p.metrics.interventionRate}%</span>
            ${sigBadge(p.significance)}
          </div>`).join('')}
        </div>`;
    } catch (e) { el.innerHTML = `<span style="color:var(--danger,#dc2626)">${esc(e.message)}</span>`; }
  }

  async function loadList() {
    const el = box.querySelector('#evList');
    try {
      const list = (await api('/eval/baselines?limit=100')).data || [];
      if (!list.length) { el.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-3);font-size:13px">${t('暂无基线——采集或发布一次即生成可对比基线')}</div>`; return; }
      el.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr>
        <th>${t('套件')}</th><th>${t('标签')}</th><th>${t('任务成功率')}</th><th>${t('步数')}</th><th>${t('干预率')}</th><th>${t('对比')}</th><th>${t('时间')}</th><th></th></tr></thead><tbody>
        ${list.map(b => `<tr>
          <td style="font-size:12px">${esc(b.suite)}<div style="color:var(--text-3);font-size:11px">${esc(b.suite_type)}${b.agent_version ? ' · v' + b.agent_version : ''}</div></td>
          <td style="font-size:12px">${esc(b.label || '—')}</td>
          <td style="font-size:12px"><span style="color:${color(b.metrics.meetsSuccess)}">${b.metrics.successRate}%</span> <span style="color:var(--text-3)">(${b.metrics.passed}/${b.metrics.total})</span></td>
          <td style="font-size:12px">${b.metrics.avgSteps}</td>
          <td style="font-size:12px"><span style="color:${color(b.metrics.meetsIntervention)}">${b.metrics.interventionRate}%</span></td>
          <td style="white-space:nowrap">${diffTag(b.diff && b.diff.successRate)} <span class="tag ${b.verdict && b.verdict.ok ? 'green' : 'red'}">${b.verdict && b.verdict.ok ? t('无回退') : t('回退')}</span></td>
          <td style="font-size:11px;color:var(--text-3)">${esc((b.created_at || '').slice(5, 16))}</td>
          <td style="white-space:nowrap"><button class="btn sm" data-view="${b.id}">${t('详情')}</button> <button class="btn danger sm" data-del="${b.id}">${t('删除')}</button></td></tr>`).join('')}
      </tbody></table></div>`;
      el.querySelectorAll('[data-view]').forEach(x => x.onclick = () => openDetail(x.dataset.view));
      el.querySelectorAll('[data-del]').forEach(x => x.onclick = async () => {
        if (!(await confirmBox(t('删除该基线？此操作不可恢复。')))) return;
        try { await api('/eval/baselines/' + x.dataset.del, { method: 'DELETE' }); toast(t('已删除'), 'ok'); loadList(); loadMetrics(); }
        catch (e) { toast(e.message, 'err'); }
      });
    } catch (e) { el.innerHTML = `<div style="color:var(--danger,#dc2626)">${esc(e.message)}</div>`; }
  }

  async function openDetail(id) {
    try {
      const b = (await api('/eval/baselines/' + id)).data;
      const cases = b.cases || [];
      modal({
        title: `${t('基线详情')} #${b.id} · ${esc(b.suite)}`,
        wide: true,
        body: `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;font-size:12px">
            <span class="tag blue">${b.metrics.total} ${t('用例')}</span>
            <span class="tag ${b.metrics.meetsSuccess ? 'green' : 'red'}">${t('成功率')} ${b.metrics.successRate}%</span>
            <span class="tag gray">${t('步数')} ${b.metrics.avgSteps}</span>
            <span class="tag ${b.metrics.meetsIntervention ? 'green' : 'red'}">${t('干预率')} ${b.metrics.interventionRate}%</span>
            <span class="tag ${b.verdict && b.verdict.ok ? 'green' : 'red'}">${esc((b.verdict && b.verdict.reasons || []).join('；'))}</span>
            ${sigBadge(b.significance)}
          </div>
          <div class="table-wrap" style="max-height:400px;overflow:auto"><table class="table"><thead><tr><th>${t('用例')}</th><th>${t('通过')}</th><th>${t('得分')}</th><th>${t('步数')}</th><th>${t('干预')}</th></tr></thead><tbody>
          ${cases.map(c => `<tr><td style="font-size:12px">${esc(c.id || '—')}${c.note ? `<div style="color:var(--text-3);font-size:11px">${esc(c.note)}</div>` : ''}</td>
            <td><span class="tag ${c.passed ? 'green' : 'red'}">${c.passed ? t('通过') : t('未过')}</span></td>
            <td style="font-size:12px">${c.score}</td><td style="font-size:12px">${c.steps}</td><td>${c.intervened ? '<span class="tag orange">✓</span>' : ''}</td></tr>`).join('') || `<tr><td colspan="5" class="empty">${t('无用例明细')}</td></tr>`}
          </tbody></table></div>`,
        foot: `<button class="btn" data-close>${t('关闭')}</button>`,
        onMount(m, close) { m.querySelector('[data-close]').onclick = close; },
      });
    } catch (e) { toast(e.message, 'err'); }
  }

  // 数据源切换
  const srcSel = box.querySelector('#evSrc');
  srcSel.onchange = () => {
    const isCases = srcSel.value === 'cases';
    box.querySelector('#evCases').style.display = isCases ? '' : 'none';
    box.querySelector('#evAgent').style.display = isCases ? 'none' : '';
  };

  box.querySelector('#evRun').onclick = async () => {
    const out = box.querySelector('#evOut');
    const sel = box.querySelector('#evSuite');
    const opt = sel.selectedOptions[0];
    const suite = sel.value;
    if (!suite) { toast(t('请选择套件'), 'err'); return; }
    const src = srcSel.value;
    let cases = null, agent_id = null;
    if (src === 'cases') {
      try { cases = JSON.parse(box.querySelector('#evCases').value || '[]'); } catch { toast(t('用例 JSON 解析失败'), 'err'); return; }
      if (!cases.length) { toast(t('请填写用例 JSON'), 'err'); return; }
    } else {
      agent_id = Number(box.querySelector('#evAgent').value);
      if (!agent_id) { toast(t('遥测数据源需填写智能体 ID'), 'err'); return; }
    }
    out.innerHTML = `<span style="color:var(--text-3)">${t('采集中…')}</span>`;
    try {
      const body = { suite, suite_type: opt?.dataset.type || 'agent', ref_id: opt?.dataset.ref ? Number(opt.dataset.ref) : undefined, label: box.querySelector('#evLabel').value.trim() };
      if (cases) body.cases = cases; else body.agent_id = agent_id;
      const b = (await api('/eval/baselines', { method: 'POST', body })).data;
      out.innerHTML = `<span class="tag ${b.metrics.meetsSuccess ? 'green' : 'red'}">${t('成功率')} ${b.metrics.successRate}%</span>
        <span class="tag gray">${t('步数')} ${b.metrics.avgSteps}</span>
        <span class="tag ${b.metrics.meetsIntervention ? 'green' : 'red'}">${t('干预率')} ${b.metrics.interventionRate}%</span>
        <span class="tag ${b.verdict && b.verdict.ok ? 'green' : 'red'}">${esc((b.verdict && b.verdict.reasons || []).join('；'))}</span>`;
      loadList(); loadMetrics();
    } catch (e) { out.innerHTML = `<span style="color:var(--danger,#dc2626)">${esc(e.message)}</span>`; }
  };

  box.querySelector('#evImport').onclick = async () => {
    let tpl = {};
    try { tpl = (await api('/eval/template/swe-bench-lite')).data; } catch { }
    modal({
      title: 'SWE-bench-lite ' + t('导入'),
      wide: true,
      body: `<div style="font-size:12px;line-height:1.8;color:var(--text-2);margin-bottom:8px">
          ${t('粘贴 SWE-bench-lite instance 数组，导入为平台内部用例（成功判据：补丁通过 FAIL_TO_PASS 测试数 / 总测试数）。')}
          <div style="margin-top:6px;color:var(--text-3)">${t('样例')}：<code style="font-size:11px">${esc(JSON.stringify(tpl.sample || []))}</code></div>
        </div>
        <textarea class="input" id="sbInst" rows="6" style="width:100%;font-family:monospace;font-size:12px" placeholder='[{"instance_id":"...","FAIL_TO_PASS":["t1","t2"],"passed_tests":2}]'>${esc(JSON.stringify(tpl.sample || [], null, 0))}</textarea>
        <div id="sbImpOut" style="margin-top:8px;font-size:12px"></div>`,
      foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-go>${t('导入预览')}</button>`,
      onMount(m, close) {
        m.querySelector('[data-cancel]').onclick = close;
        m.querySelector('[data-go]').onclick = async () => {
          const o = m.querySelector('#sbImpOut');
          let rows; try { rows = JSON.parse(m.querySelector('#sbInst').value || '[]'); } catch { toast(t('JSON 解析失败'), 'err'); return; }
          try {
            const d = (await api('/eval/import/swe-bench-lite', { method: 'POST', body: { instances: rows } })).data;
            o.innerHTML = `<span class="tag green">${d.cases.length} ${t('条用例')}</span> <span class="tag blue">${t('成功率')} ${d.metrics.successRate}%</span> <span class="tag gray">${t('步数')} ${d.metrics.avgSteps}</span>`;
          } catch (e) { o.innerHTML = `<span style="color:var(--danger,#dc2626)">${esc(e.message)}</span>`; }
        };
      },
    });
  };

  async function openRunner() {
    let probe = {};
    try { probe = (await api('/eval/runner/probe')).data || {}; } catch { }
    let tpl = {};
    try { tpl = (await api('/eval/template/swe-bench-lite')).data; } catch { }
    modal({
      title: t('外部 runner 执行 SWE-bench-lite'),
      wide: true,
      body: `<div style="font-size:12px;line-height:1.8;color:var(--text-2);margin-bottom:8px">
          ${t('平台不捆绑 SWE-bench harness；配置外部 runner 命令后即可驱动真实执行（平台把 instances 写入 stdin，读取 predictions JSON）。')}
          <div style="margin-top:6px">${probe.configured ? `<span class="tag green">${t('已配置')}</span> <code>${esc(probe.command)}</code>` : `<span class="tag orange">${t('未配置')}</span>`}</div>
          ${probe.note ? `<div style="color:var(--text-3);margin-top:4px">${esc(probe.note)}</div>` : ''}
        </div>
        <label style="font-size:12px;color:var(--text-3)">${t('runner 命令（留空则用环境变量 SWEBENCH_RUNNER_CMD）')}
          <input class="input" id="rnCmd" placeholder="python3 run_swebench.py --dataset lite" value="${esc(probe.command || '')}"></label>
        <label style="font-size:12px;color:var(--text-3);display:block;margin-top:8px">instances JSON
          <textarea class="input" id="rnInst" rows="6" style="width:100%;font-family:monospace;font-size:12px">${esc(JSON.stringify(tpl.sample || [], null, 0))}</textarea></label>
        <div id="rnOut" style="margin-top:8px;font-size:12px"></div>`,
      foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-go>${t('执行')}</button>`,
      onMount(m, close) {
        m.querySelector('[data-cancel]').onclick = close;
        m.querySelector('[data-go]').onclick = async () => {
          const o = m.querySelector('#rnOut');
          let rows; try { rows = JSON.parse(m.querySelector('#rnInst').value || '[]'); } catch { toast(t('JSON 解析失败'), 'err'); return; }
          if (!rows.length) { toast(t('instances 为空'), 'err'); return; }
          o.innerHTML = `<span style="color:var(--text-3)">${t('执行中…（受 runner 超时约束）')}</span>`;
          try {
            const d = (await api('/eval/runner/swe-bench-lite', { method: 'POST', body: { instances: rows, command: m.querySelector('#rnCmd').value.trim() || undefined } })).data;
            o.innerHTML = `<span class="tag green">${d.metrics.total} ${t('实例')}</span>
              <span class="tag ${d.metrics.meetsSuccess ? 'green' : 'red'}">${t('成功率')} ${d.metrics.successRate}%</span>
              <span class="tag gray">${t('步数')} ${d.metrics.avgSteps}</span>
              <span class="tag ${d.metrics.meetsIntervention ? 'green' : 'red'}">${t('干预率')} ${d.metrics.interventionRate}%</span>
              ${d.baseline ? `<span class="tag blue">${t('已落基线')} #${d.baseline.id}</span>` : ''}`;
            loadList(); loadMetrics();
          } catch (e) { o.innerHTML = `<span style="color:var(--danger,#dc2626)">${esc(e.message)}</span>`; }
        };
      },
    });
  }

  box.querySelector('#evRelLoad').onclick = async () => {
    const id = Number(box.querySelector('#evRelAgent').value);
    const el = box.querySelector('#evReleases');
    if (!id) { toast(t('请填写智能体 ID'), 'err'); return; }
    el.innerHTML = `<span style="color:var(--text-3)">${t('加载中…')}</span>`;
    try {
      const list = (await api('/eval/releases/' + id)).data || [];
      if (!list.length) { el.innerHTML = `<div style="padding:14px;text-align:center;color:var(--text-3);font-size:13px">${t('该智能体暂无发布历史（画布模式发布才记录版本）')}</div>`; return; }
      el.innerHTML = list.map(r => `<div style="padding:10px 0;border-bottom:1px solid var(--line,#eee)">
        <div style="font-size:13px"><b>v${r.version}</b> <span style="color:var(--text-3);font-size:12px">${esc(r.note || '')} · ${esc(r.published_by || '')} · ${esc((r.created_at || '').slice(0, 16))}</span></div>
        ${r.baseline ? `<div style="margin-top:4px;font-size:12px">${t('基线')}：<span style="color:${color(r.baseline.metrics.meetsSuccess)}">${t('成功率')} ${r.baseline.metrics.successRate}%</span> · ${t('步数')} ${r.baseline.metrics.avgSteps} · <span style="color:${color(r.baseline.metrics.meetsIntervention)}">${t('干预率')} ${r.baseline.metrics.interventionRate}%</span> <span class="tag ${r.baseline.verdict && r.baseline.verdict.ok ? 'green' : 'red'}">${r.baseline.verdict && r.baseline.verdict.ok ? t('无回退') : t('回退')}</span></div>` : `<div style="margin-top:4px;font-size:12px;color:var(--text-3)">${t('无关联基线')}</div>`}
      </div>`).join('');
    } catch (e) { el.innerHTML = `<span style="color:var(--danger,#dc2626)">${esc(e.message)}</span>`; }
  };

  // ---------- M4 AI-03（2026-11-23）：RAG 质量基线（检索→生成→RAGAS 四指标；POST /api/eval/rag-baseline） ----------
  const ragKbSel = box.querySelector('#ragKb');
  const ragEvalSel = box.querySelector('#ragEval');
  const ragScoreBadge = (v) => v == null ? '<span style="color:var(--text-3)">—</span>'
    : `<b style="color:${+v >= 0.6 ? 'var(--ok,#16a34a)' : +v >= 0.3 ? 'var(--text-2)' : 'var(--danger,#dc2626)'}">${(+v).toFixed(2)}</b>`;

  async function loadRagKbs() {
    try {
      const d = (await api('/knowledge')).data;
      const kbs = Array.isArray(d) ? d : (d && (d.list || d.kbs)) || [];
      ragKbSel.innerHTML = kbs.length
        ? `<option value="">${t('选择知识库')}</option>` + kbs.map(k => `<option value="${k.id}">${esc(k.name)}</option>`).join('')
        : `<option value="">${t('暂无知识库')}</option>`;
      ragKbSel.onchange = loadRagEvals;
    } catch (e) { ragKbSel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  }

  async function loadRagEvals() {
    const kbId = ragKbSel.value;
    if (!kbId) { ragEvalSel.innerHTML = `<option value="">${t('选择该库的评测集')}</option>`; return; }
    ragEvalSel.innerHTML = `<option value="">${t('加载中…')}</option>`;
    try {
      const list = (await api(`/knowledge/${kbId}/evaluations`)).data || [];
      ragEvalSel.innerHTML = list.length
        ? list.map(e => `<option value="${e.id}">${esc(e.name)}（${e.dataset_count} ${t('条')}）</option>`).join('')
        : `<option value="">${t('该库暂无评测集（先在知识库页「召回测试」保存）')}</option>`;
    } catch (e) { ragEvalSel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  }

  const ragMetricCard = (label, v, sub) => `<div style="flex:1;min-width:140px;padding:14px;border:1px solid var(--line,#e5e7eb);border-radius:12px;background:var(--bg-2,#fafbfc)">
    <div style="font-size:12px;color:var(--text-3)">${esc(label)}</div>
    <div style="font-size:24px;font-weight:700;margin:4px 0;color:${v == null ? 'var(--text-3)' : +v >= 0.6 ? 'var(--ok,#16a34a)' : +v >= 0.3 ? 'var(--text-2)' : 'var(--danger,#dc2626)'}">${v == null ? '—' : (+v).toFixed(2)}</div>
    <div style="font-size:11px;color:var(--text-3)">${esc(sub || '')}</div>
  </div>`;

  box.querySelector('#ragRun').onclick = async () => {
    const kbId = +ragKbSel.value;
    const evalId = +ragEvalSel.value;
    if (!kbId) return toast(t('请选择知识库'), 'err');
    if (!evalId) return toast(t('请选择该库的评测集'), 'err');
    const btn = box.querySelector('#ragRun');
    const out = box.querySelector('#ragOut');
    btn.disabled = true; btn.textContent = `⏳ ${t('运行中…')}`;
    out.innerHTML = `<span style="color:var(--text-3);font-size:13px">${t('逐条检索并生成回答中（用时取决于用例数与模型）…')}</span>`;
    try {
      const d = (await api('/eval/rag-baseline', { method: 'POST', body: { kb_id: kbId, evaluation_id: evalId, top_n: +box.querySelector('#ragTopN').value || 5 } })).data;
      const m = d.metrics || {};
      const four = [['context_precision', t('上下文精确率'), t('相关片段排序质量')], ['context_recall', t('上下文召回率'), t('所需信息覆盖度')], ['answer_relevancy', t('答案相关性'), t('回答对题程度')], ['faithfulness', t('答案忠实度'), t('事实被片段支撑比例')]];
      out.innerHTML = `
        <div style="font-size:13px;margin-bottom:8px"><b>${esc(d.name)}</b> · ${t('基线')} #${d.id} · ${d.cases} ${t('用例')}
          ${m.evaluated_answers > 0 ? ` · ${m.evaluated_answers} ${t('可评答案')}` : ` · <span style="color:var(--danger,#dc2626)">${t('未配置模型供应商——答案侧四指标不可评（仅检索侧）')}</span>`}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">${four.map(([k, label, sub]) => ragMetricCard(label, m[k], sub)).join('')}</div>
        <div style="margin-top:10px">${(d.detail || []).map(c => `
          <div style="border:1px solid var(--line,#e5e7eb);border-radius:8px;padding:8px 10px;margin-bottom:8px;font-size:12px">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center">
              <b>${esc(c.query)}</b>
              ${c.retrieval ? `<span><span class="tag ${c.retrieval.top1 ? 'green' : c.retrieval.hitK ? 'orange' : 'red'}">${c.retrieval.top1 ? t('Top-1 命中') : c.retrieval.hitK ? t('Top-K 命中') : t('未命中')}</span> <span class="tag gray" style="font-size:10px">MRR ${(c.retrieval.mrr || 0).toFixed(2)} · NDCG ${(c.retrieval.ndcg || 0).toFixed(2)}</span></span>` : ''}
            </div>
            ${c.metrics ? `<div style="color:var(--text-3);margin-top:4px">${t('四指标')}：${four.map(([k, label]) => `${label} ${c.metrics[k] == null ? '—' : (+c.metrics[k]).toFixed(2)}`).join(' · ')} <span class="tag gray" style="font-size:10px">${c.mode === 'llm' ? t('LLM 裁判') : c.mode === 'heuristic' ? t('启发式') : ''}</span></div>` : (c.answer == null ? `<div style="color:var(--text-3);margin-top:4px">${t('未生成答案（无模型供应商）')}</div>` : '')}
            ${c.error ? `<div style="color:var(--danger,#dc2626);margin-top:4px">⚠️ ${esc(c.error)}</div>` : ''}
            ${c.answer ? `<div style="color:var(--text-3);margin-top:4px;background:var(--bg-2,#fafbfc);border-radius:6px;padding:6px 8px">💬 ${esc(String(c.answer).slice(0, 160))}${String(c.answer).length > 160 ? '…' : ''}</div>` : ''}
          </div>`).join('')}
        </div>`;
      loadRagHistory();
      toast(t('RAG 基线已生成（基线 #{id}）').replace('{id}', d.id));
    } catch (e) {
      out.innerHTML = `<span style="color:var(--danger,#dc2626);font-size:13px">${esc(e.message || t('运行失败'))}</span>`;
    } finally { btn.disabled = false; btn.textContent = t('运行 RAG 基线'); }
  };

  async function loadRagHistory() {
    const el = box.querySelector('#ragHistory');
    try {
      const rows = (((await api('/eval/suites')).data || {}).suites || []).filter(s => s.suite_type === 'rag');
      if (!rows.length) { el.innerHTML = `<div style="color:var(--text-3);font-size:13px;text-align:center;padding:10px">${t('暂无 RAG 基线——上方运行一次即生成')}</div>`; return; }
      const f = v => v == null ? '—' : (+v).toFixed(2);
      el.innerHTML = `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>${t('名称')}</th><th>${t('综合分')}</th><th>${t('上下文精确率')}</th><th>${t('上下文召回率')}</th><th>${t('答案相关性')}</th><th>${t('答案忠实度')}</th><th>${t('可评答案')}</th><th>${t('时间')}</th></tr></thead>
        <tbody>${rows.map(s => { const m = s.metrics || {};
          return `<tr><td><b>${esc(s.name)}</b></td><td>${ragScoreBadge(s.score)}</td><td>${f(m.context_precision)}</td><td>${f(m.context_recall)}</td><td>${f(m.answer_relevancy)}</td><td>${f(m.faithfulness)}</td><td>${m.evaluated_answers ?? '—'}/${m.cases ?? '—'}</td><td style="color:var(--text-3)">${esc((s.created_at || '').slice(0, 16))}</td></tr>`; }).join('')}</tbody>
      </table></div>`;
    } catch (e) { el.innerHTML = `<span style="color:var(--danger,#dc2626);font-size:13px">${esc(e.message)}</span>`; }
  }

  box.querySelector('#evTrendLoad').onclick = renderTrend;
  box.querySelector('#evTrendAxis').onchange = () => { if (box.querySelector('#evTrend svg')) renderTrend(); };
  box.querySelector('#evRunner').onclick = openRunner;

  // ---------- AI-R3（2026-12-02）：夜跑转正状态横幅 + RAG 四指标趋势看板 ----------
  const RAG_METS = [
    ['context_precision', t('上下文精确率'), '#2452e4'],
    ['context_recall', t('上下文召回率'), '#16a34a'],
    ['answer_relevancy', t('答案相关性'), '#f59e0b'],
    ['faithfulness', t('答案忠实度'), '#8b5cf6'],
  ];
  const fmt2 = (v) => v == null || v === '' ? '—' : (+v).toFixed(2);

  async function loadNightlyStatus() {
    const el = box.querySelector('#ragNightly');
    try {
      const s = (await api('/eval/nightly-status')).data || {};
      if (s.mode === 'weekly') {
        el.innerHTML = `<span class="tag blue">🧭 ${t('周报趋势模式')}</span>
          <span class="tag green">${t('已转正')} ${esc((s.transitioned_at || '').slice(0, 10))}</span>
          <span class="tag gray">${t('每')} ${s.weekly_interval_days || 7} ${t('天自动重跑并产出周报')} · ${t('最近夜跑')} ${esc(s.last_run_day || '—')}</span>`;
      } else {
        const need = s.required_nights || 7, cur = s.clean_streak || 0;
        el.innerHTML = `<span class="tag orange">🔭 ${t('夜跑观察期')}</span>
          <span class="tag ${cur > 0 ? 'green' : 'gray'}">${t('连续零回归')} ${cur}/${need} ${t('晚')}</span>
          ${s.obs_start ? `<span class="tag gray">${t('起算')} ${esc(s.obs_start)} · ${t('最近夜跑')} ${esc(s.last_run_day || '—')}</span>` : ''}
          <span class="tag gray">${t('连续')} ${need} ${t('晚零回归后自动转周报趋势模式（D-8 分级预算）')}</span>`;
      }
    } catch { el.innerHTML = ''; }
  }

  async function loadRagTrendSuites() {
    const sel = box.querySelector('#ragTrendSuite');
    try {
      const list = (((await api('/eval/suites')).data || {}).suites || []).filter(s => s.suite_type === 'rag');
      sel.innerHTML = list.length
        ? list.map(s => `<option value="${esc(s.name)}" data-ref="${s.ref_id != null ? s.ref_id : ''}">${esc(s.label || s.name)}</option>`).join('')
        : `<option value="">${t('暂无 RAG 评测集')}</option>`;
    } catch (e) { sel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  }

  // 零依赖手绘 SVG：四指标 0~1.0 折线；null 段断开（无答案轮）；劣化点标红放大
  function ragTrendSvg(pts) {
    const W = 660, H = 230, padL = 36, padR = 16, padT = 14, padB = 30;
    const iw = W - padL - padR, ih = H - padT - padB, n = pts.length;
    const X = (i) => n === 1 ? padL + iw / 2 : padL + iw * i / (n - 1);
    const Y = (v) => padT + ih * (1 - Math.max(0, Math.min(1, v)));
    const num = (m, k) => (m && m[k] != null && m[k] !== '' && Number.isFinite(+m[k])) ? +m[k] : null;
    const series = (k, c) => {
      const seg = pts.map((p, i) => (num(p.metrics, k) == null ? null : `${X(i).toFixed(1)},${Y(num(p.metrics, k)).toFixed(1)}`));
      const runs = []; let cur = [];
      seg.forEach(s => { if (s == null) { if (cur.length) runs.push(cur); cur = []; } else cur.push(s); });
      if (cur.length) runs.push(cur);
      const lines = runs.map(r => `<polyline fill="none" stroke="${c}" stroke-width="2" points="${r.join(' ')}"/>`).join('');
      const dots = pts.map((p, i) => num(p.metrics, k) == null ? '' :
        `<circle cx="${X(i)}" cy="${Y(num(p.metrics, k))}" r="${p.verdict === 'degraded' ? 4.5 : 3}" fill="${p.verdict === 'degraded' ? 'var(--danger,#dc2626)' : c}"><title>${esc(p.label || ('#' + p.id))}: ${fmt2(num(p.metrics, k))}</title></circle>`).join('');
      return lines + dots;
    };
    const grid = [0, 0.25, 0.5, 0.75, 1].map(g => `<line x1="${padL}" y1="${Y(g)}" x2="${W - padR}" y2="${Y(g)}" stroke="var(--line,#eee)"/><text x="${padL - 6}" y="${Y(g) + 4}" font-size="10" fill="var(--text-3)" text-anchor="end">${g}</text>`).join('');
    const xl = pts.map((p, i) => `<text x="${X(i)}" y="${H - 8}" font-size="10" fill="var(--text-3)" text-anchor="middle">${esc(String(p.label || '').slice(5, 10))}</text>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-width:${W}px" role="img">${grid}${RAG_METS.map(([k, , c]) => series(k, c)).join('')}${xl}</svg>
      <div style="font-size:12px;color:var(--text-3);margin-top:4px">${RAG_METS.map(([, lb, c]) => `<span style="color:${c}">━</span> ${lb}`).join(' &nbsp; ')} &nbsp; <span style="color:var(--danger,#dc2626)">●</span> ${t('劣化点')}</div>`;
  }

  async function renderRagTrend() {
    const sel = box.querySelector('#ragTrendSuite');
    const el = box.querySelector('#ragTrend');
    const suite = sel.value; const opt = sel.selectedOptions[0];
    if (!suite) { toast(t('请选择评测集'), 'err'); return; }
    el.innerHTML = `<span style="color:var(--text-3)">${t('加载中…')}</span>`;
    try {
      const d = (await api(`/eval/trend?suite=${encodeURIComponent(suite)}&suite_type=rag&ref_id=${encodeURIComponent(opt?.dataset.ref || '')}`)).data;
      const pts = d.points || [];
      if (!pts.length) { el.innerHTML = `<div style="padding:16px;text-align:center;color:var(--text-3);font-size:13px">${t('该评测集暂无趋势点（夜跑/重跑后自动追加）')}</div>`; return; }
      const s = d.summary || {}; const net = s.net_pp || {};
      const chips = [
        `<span class="tag blue">${pts.length} ${t('个趋势点')}</span>`,
        `<span class="tag red">${t('劣化点')} ${s.degraded_points ?? 0}</span>`,
        `<span class="tag green">${t('改善点')} ${s.improved_points ?? 0}</span>`,
        ...RAG_METS.filter(([k]) => net[k] != null).map(([k, lb]) => `<span class="tag gray">${lb} ${net[k] > 0 ? '+' : ''}${net[k]}pp</span>`),
      ];
      el.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;font-size:12px;margin-bottom:10px">${chips.join('')}</div>${ragTrendSvg(pts)}
        <div style="margin-top:10px;display:flex;flex-direction:column;gap:5px">${pts.map(p => `<div style="font-size:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <b style="min-width:88px">${esc(p.label || ('#' + p.id))}</b>
          <span style="color:var(--text-3)">${RAG_METS.map(([k]) => fmt2(p.metrics[k])).join(' / ')}</span>
          ${p.verdict === 'first' ? `<span class="tag gray">${t('首次')}</span>` : p.verdict === 'degraded' ? `<span class="tag red">${t('劣化')}</span>` : p.verdict === 'improved' ? `<span class="tag green">${t('改善')}</span>` : `<span class="tag gray">${t('平稳')}</span>`}
        </div>`).join('')}</div>`;
    } catch (e) { el.innerHTML = `<span style="color:var(--danger,#dc2626)">${esc(e.message)}</span>`; }
  }

  box.querySelector('#ragTrendLoad').onclick = renderRagTrend;
  loadNightlyStatus();   // AI-R3：夜跑观察期/周报模式状态横幅
  loadRagTrendSuites();  // AI-R3：RAG 四指标趋势看板

  loadMetrics();
  loadSuites();
  loadTrendSuites();
  loadList();
  loadRagKbs();     // M4 AI-03：RAG 质量基线（知识库/评测集下拉 + 历史表）
  loadRagHistory();
}
