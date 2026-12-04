/** 后台-数据看板（2026-12-03 集成版）：运营指标总览 + 系统监控 + 日志审计 + 运营监控（原「系统监控」「运营监控」两页内容并入本页） */
import { api } from '../api.js';
import { esc, lineChart, barChart, fmtNum, fmtBytes, fmtUptime, pager, toast, modal, confirmBox } from '../ui.js';
import { t } from '../i18n.js';

export async function render(el) {
  el.innerHTML = `<div class="empty-box"><div class="big">⏳</div>${t('加载中…')}</div>`;
  const j = await api('/stats/dashboard');
  const d = j.data;
  // P0-3b 界面补齐：edition 版本快照消费（此前 GET /api/edition 后端已交付但无 UI 展示）
  let editionHtml = '';
  try {
    const ed = (await api('/edition')).data;
    editionHtml = `<span class="tag ${ed.licensed ? 'green' : 'gray'}" style="margin-left:10px;vertical-align:middle">${ed.licensed ? '✅' : '🆓'} ${esc(ed.name || (ed.licensed ? t('专业版') : t('社区版')))}${ed.licensed && ed.expires_at ? ` · ${t('到期')} ${esc(ed.expires_at)}` : ''}</span>`;
  } catch { /* 版本信息加载失败不影响看板 */ }
  const cards = [
    { label: t('智能体总量'), num: d.cards.agentTotal, color: '#2452e4', sub: `${t('已发布')} ${d.cards.agentPublished} · ${t('含草稿（前台只展示已发布，且分类 tab 会再过滤——数字小于本卡为正常）')}` },
    { label: t('用户总量'), num: d.cards.userTotal, color: '#7c3aed', sub: t('平台注册用户') },
    { label: t('知识库数量'), num: d.cards.kbTotal, color: '#059669', sub: `${t('文件')} ${d.cards.kbFiles} ${t('个')}` },
    { label: t('Token 总消耗'), num: fmtNum(d.cards.tokenTotal), color: '#d97706', sub: t('全部会话累计') },
    { label: t('定时/单次任务'), num: d.cards.taskTotal, color: '#db2777', sub: t('任务管理模块') },
  ];

  // 今日摘要（口径透明化：活跃=当日发过消息的去重用户数；测试者反馈"总消耗 7900 但趋势图 0"实为误读——图上今日是用户数 1，非 token）
  const today = d.days[d.days.length - 1] || '';
  const todayIdx = d.days.length - 1;
  const todayActive = d.activeUsers[todayIdx] ?? 0;
  const todayTokens = d.tokensByDay[todayIdx] ?? 0;

  el.innerHTML = `
    <div class="page-head"><h2>${t('数据看板')}${editionHtml}</h2><div class="desc">${t('平台核心运营指标 + 系统监控 + 日志审计一体化总览（统计范围：全部数据 / 近 7 天趋势）')}</div></div>
    <div class="grid-stats">${cards.map(c => `
      <div class="stat-card">
        <div class="label">${c.label}</div>
        <div class="num" style="color:${c.color}">${c.num}</div>
        <div class="sub">${c.sub}</div>
        <div class="accent" style="background:${c.color}"></div>
      </div>`).join('')}
    </div>
    <div class="card db-notes" style="margin-top:16px;padding:10px 16px;display:flex;gap:18px;flex-wrap:wrap;align-items:center;font-size:12.5px;color:var(--text-2)">
      <b style="color:var(--text)">📊 ${t('今日（')}${today}）</b>
      <span>👤 ${t('活跃用户')} <b style="color:var(--text)">${todayActive}</b> ${t('人（发过消息的账号去重——1 人也是正常值，非 0 值异常）')}</span>
      <span>🪙 ${t('Token 消耗')} <b style="color:var(--text)">${fmtNum(todayTokens)}</b>（${t('与右上角「Token 总消耗」口径不同：趋势图仅计当日')}）</span>
      <span>💬 ${t('消息量与模型调用次数不入趋势图（另一口径）')}</span>
    </div>
    <div class="grid-2" style="margin-top:16px">
      <div class="card"><h3>${t('活跃用户趋势')} <span class="sub">${t('近 7 天 · 纵轴 = 当日发消息的去重用户数（人）')}</span></h3><div class="chart-box"><canvas id="c1"></canvas></div></div>
      <div class="card"><h3>${t('Token 消耗趋势')} <span class="sub">${t('近 7 天 · 纵轴 = 当日 messages.tokens 合计')}</span></h3><div class="chart-box"><canvas id="c2"></canvas></div></div>
    </div>
    <div class="card" style="margin-top:16px"><h3>${t('智能体增长趋势')} <span class="sub">${t('累计创建数')}</span></h3><div class="chart-box"><canvas id="c3"></canvas></div></div>
    <div class="grid-3" style="margin-top:16px">
       ${[
      { title: t('智能体对话数 TOP10'), key: 'topChat', unit: t('次') },
      { title: t('智能体用户数 TOP10'), key: 'topUsers', unit: t('人') },
      { title: t('Token 消耗 TOP10'), key: 'topTokens', unit: '' },
    ].map(cfg => `
      <div class="card">
        <h3>${cfg.title}</h3>
        <table class="tbl"><tbody>
          ${d[cfg.key].map((r, i) => `
            <tr><td style="width:34px">${['🥇', '🥈', '🥉'][i] || (i + 1)}</td><td>${esc(r.name)}</td><td style="text-align:right"><b>${fmtNum(r.c)}</b> ${cfg.unit}</td></tr>`).join('')
      || `<tr><td class="empty" colspan="3">${t('暂无数据')}</td></tr>`}
         </tbody></table>
      </div>`).join('')}
    </div>
    <div id="deptCostBox"></div>

    <!-- ===== 系统监控（原「系统监控」页 · 2026-12-03 并入） ===== -->
    <div class="card" style="margin-top:16px" id="sysBox">
      <h3>📡 ${t('系统监控')} <span class="sub">${t('服务资源监控（CPU/内存/磁盘真实指标）· 看板内为快照，点刷新重取')}</span>
        <button class="btn sm" id="sysRefresh" style="margin-left:auto">${t('刷新')}</button></h3>
      <div id="sysPane"><div class="empty-box" style="padding:18px">${t('加载中…')}</div></div>
    </div>

    <!-- ===== 日志审计（原「系统监控」页操作/异常日志 tab · 2026-12-03 并入） ===== -->
    <div class="card" style="margin-top:16px">
      <h3>📋 ${t('日志审计')} <span class="sub">op_logs / err_logs</span></h3>
      <div class="tabs" id="logTabs" style="margin-bottom:12px">
        <div class="tab active" data-t="op">${t('操作日志')}</div>
        <div class="tab" data-t="err">${t('异常日志')}</div>
      </div>
      <div id="logPane"></div>
    </div>

    <!-- ===== 运营监控（原「运营监控」页 · 2026-12-03 并入） ===== -->
    <div id="opsBox"><div class="empty-box" style="padding:18px">${t('加载中…')}</div></div>`;

  // ---------- 部门成本报表（原有） ----------
  try {
    const dc = (await api('/stats/dept-cost')).data;
    const rows = dc.departments || [];
    el.querySelector('#deptCostBox').innerHTML = `
      <div class="card" style="margin-top:16px">
        <h3>💰 ${t('部门月度成本报表')} <span class="sub">${t('当前月份：')}${dc.month} · ${t('全平台合计')} ¥${dc.totalCost.toFixed(2)} · ${t('单价未配置的模型不计入成本')}</span></h3>
        ${rows.length ? `<table class="tbl"><thead><tr>
          <th>${t('部门')}</th><th>${t('成员数（本月有调用）')}</th><th>${t('Token 消耗')}</th><th>${t('成本（元）')}</th><th>${t('月度预算')}</th><th>${t('使用率')}</th>
        </tr></thead><tbody>
          ${rows.map(r => {
      const pct = r.budget > 0 ? Math.round(r.cost / r.budget * 100) : null;
      const pctHtml = pct == null ? `<span style="color:var(--text-3)">${t('未设预算')}</span>`
        : `<span class="tag ${pct >= 100 ? 'red' : pct >= 80 ? 'orange' : 'green'}">${pct}%</span>`;
      return `<tr${r.dept_id == null ? ' style="color:var(--text-3)"' : ''}>
              <td>${esc(r.dept_name)}</td><td>${r.members}</td><td>${fmtNum(r.tokens)}</td>
              <td><b>¥${Number(r.cost || 0).toFixed(2)}</b></td>
              <td>${r.budget > 0 ? '¥' + r.budget : '—'}</td><td>${pctHtml}</td></tr>`;
    }).join('')}
        </tbody></table>` : `<div class="empty-box" style="padding:18px">${t('本月暂无模型用量记录（对话后将按单价自动归集各部门成本）')}</div>`}
      </div>`;
  } catch (e) { /* 部门成本报表加载失败不影响看板其余部分 */ }

  // ---------- 系统监控快照 ----------
  async function loadSys() {
    const pane = el.querySelector('#sysPane');
    try {
      const dd = (await api('/monitor/server')).data;
      const memPct = dd.mem.pct;
      const diskPct = dd.disk ? dd.disk.pct : 0;
      pane.innerHTML = `
        <div class="grid-stats">
          ${[
        { l: t('CPU 使用率'), v: (dd.samples.at(-1)?.cpu ?? 0) + '%', c: '#2452e4', p: dd.samples.at(-1)?.cpu ?? 0 },
        { l: t('内存使用率'), v: memPct + '%', c: '#7c3aed', p: memPct, sub: `${fmtBytes(dd.mem.total - dd.mem.free)} / ${fmtBytes(dd.mem.total)}` },
        { l: t('磁盘使用率'), v: diskPct + '%', c: diskPct > 80 ? '#dc2626' : '#059669', p: diskPct, sub: dd.disk ? `${fmtBytes(dd.disk.used)} / ${fmtBytes(dd.disk.total)}` : '-' },
        { l: t('运行时长'), v: fmtUptime(dd.uptime), c: '#d97706', sub: t('进程已运行 {n}').replace('{n}', fmtUptime(dd.processUptime)) },
      ].map(c => `
            <div class="stat-card">
              <div class="label">${c.l}</div>
              <div class="num" style="color:${c.c};font-size:22px">${c.v}</div>
              <div class="progressbar" style="margin-top:8px"><i style="width:${Math.min(c.p, 100)}%"></i></div>
              ${c.sub ? `<div class="sub">${c.sub}</div>` : ''}
              <div class="accent" style="background:${c.c}"></div>
            </div>`).join('')}
        </div>
        <div class="grid-2" style="margin-top:16px">
          <div class="card" style="box-shadow:none;border:1px solid var(--border)"><h3>${t('CPU 使用率（近 90s 采样）')}</h3><div class="chart-box"><canvas id="cpuChart"></canvas></div></div>
          <div class="card" style="box-shadow:none;border:1px solid var(--border)"><h3>${t('内存使用率（近 90s 采样）')}</h3><div class="chart-box"><canvas id="memChart"></canvas></div></div>
        </div>
        <div class="card" style="box-shadow:none;border:1px solid var(--border);margin-top:12px"><h3>${t('系统信息')}</h3>
          <div class="kv">
            <span class="k">${t('主机名')}</span><span>${esc(dd.hostname)}</span>
            <span class="k">${t('操作系统')}</span><span>${esc(dd.os)}</span>
            <span class="k">CPU</span><span>${esc(dd.cpuModel)} × ${dd.cpus} ${t('核')}</span>
            <span class="k">Node ${t('版本')}</span><span class="mono">${esc(dd.nodeVersion)}</span>
            <span class="k">${t('系统负载')}</span><span class="mono">${dd.loadavg.map(x => x.toFixed(2)).join(' / ')}</span>
          </div>
        </div>`;
      const labels = dd.samples.map(s => new Date(s.t).toLocaleTimeString('zh-CN', { hour12: false }).slice(3));
      lineChart(pane.querySelector('#cpuChart'), labels, dd.samples.map(s => s.cpu), '#2452e4');
      lineChart(pane.querySelector('#memChart'), labels, dd.samples.map(s => s.mem), '#7c3aed');
    } catch (e) {
      pane.innerHTML = `<div class="empty-box" style="padding:18px"><div class="big">⚠️</div>${esc(e.message)}</div>`;
    }
  }
  el.querySelector('#sysRefresh').onclick = loadSys;
  loadSys();

  // ---------- 日志审计（操作/异常 tabs + 分页 + 搜索 + 清空） ----------
  const logPane = el.querySelector('#logPane');
  let logTab = 'op';
  async function loadLogs(page) {
    try {
      if (logTab === 'op') {
        const kw = logPane.querySelector?.('#op_kw')?.value?.trim() || '';
        const jj = await api(`/monitor/op-logs?page=${page}&size=15${kw ? `&keyword=${encodeURIComponent(kw)}` : ''}`);
        const { list, total } = jj.data;
        logPane.innerHTML = `
          <div class="toolbar">
            <input class="input" id="op_kw" placeholder="${t('🔍 搜索用户/操作/详情')}" style="width:260px" value="${esc(kw)}">
            <span style="color:var(--text-2)">${t('共 {n} 条').replace('{n}', total)}</span>
          </div>
          <div class="table-wrap"><table class="tbl">
            <thead><tr><th>${t('时间')}</th><th>${t('用户')}</th><th>${t('操作')}</th><th>${t('详情')}</th><th>IP</th></tr></thead>
            <tbody>${list.map(l => `
              <tr>
                <td style="color:var(--text-3);white-space:nowrap">${esc(l.created_at)}</td>
                <td><b>${esc(l.username)}</b></td>
                <td><span class="tag blue">${esc(t(l.action))}</span></td>
                <td style="color:var(--text-2)">${esc(l.detail || '-')}</td>
                <td class="mono">${esc(l.ip || '-')}</td>
              </tr>`).join('') || `<tr><td colspan="5" class="empty">${t('暂无日志')}</td></tr>`}
           </tbody>
         </table></div>
          <div class="pager" id="opPager"></div>`;
        logPane.querySelector('#op_kw').oninput = () => loadLogs(1);
        pager(logPane.querySelector('#opPager'), { page, size: 15, total, onChange: loadLogs });
      } else {
        const jj = await api(`/monitor/err-logs?page=${page}&size=15`);
        const { list, total } = jj.data;
        logPane.innerHTML = `
          <div class="toolbar">
            <span style="color:var(--text-2)">${t('共 {n} 条异常').replace('{n}', total)}</span>
            <button class="btn danger" id="clearErr">${t('清空异常日志')}</button>
          </div>
          <div class="table-wrap"><table class="tbl">
            <thead><tr><th>${t('时间')}</th><th>${t('来源')}</th><th>${t('异常信息')}</th></tr></thead>
            <tbody>${list.map(l => `
              <tr>
                <td style="color:var(--text-3);white-space:nowrap">${esc(l.created_at)}</td>
                <td><span class="tag red">${esc(l.source)}</span></td>
                <td style="color:var(--danger)">${esc(l.message)}</td>
              </tr>`).join('') || `<tr><td colspan="3" class="empty">${t('暂无异常')}</td></tr>`}
           </tbody>
         </table></div>
          <div class="pager" id="errPager"></div>`;
        logPane.querySelector('#clearErr').onclick = async () => {
          if (!await confirmBox(t('清空全部异常日志？'))) return;
          await api('/monitor/err-logs', { method: 'DELETE' });
          toast(t('已清空')); loadLogs(1);
        };
        pager(logPane.querySelector('#errPager'), { page, size: 15, total, onChange: loadLogs });
      }
    } catch (e) {
      logPane.innerHTML = `<div class="empty-box" style="padding:14px">${esc(e.message)}</div>`;
    }
  }
  el.querySelectorAll('#logTabs .tab').forEach(tb => tb.onclick = () => {
    el.querySelectorAll('#logTabs .tab').forEach(x => x.classList.remove('active'));
    tb.classList.add('active');
    logTab = tb.dataset.t;
    loadLogs(1);
  });
  loadLogs(1);

  // ---------- 运营监控（空间/智能体/用户/留存 + 会话审计） ----------
  try {
    const [jo, ju] = await Promise.allSettled([api('/stats/operation'), api('/stats/users')]);
    if (jo.status !== 'fulfilled') throw new Error(jo.reason?.message || 'load failed');
    const dd = jo.value.data;
    const users = ju.status === 'fulfilled' ? ju.value.data : [];
    const box = el.querySelector('#opsBox');
    box.innerHTML = `
      <div class="card" style="margin-top:16px">
        <h3>📈 ${t('运营监控')} <span class="sub">${t('空间分布、智能体分布、活跃/留存趋势与全平台会话审计')}</span></h3>
        <div class="grid-stats">
          <div class="stat-card"><div class="label">${t('空间总量')}</div><div class="num" style="color:#059669">${dd.cards.spaceTotal}</div>
            <div class="sub">${t('企业')} ${dd.cards.spaceByType.enterprise} · ${t('部门')} ${dd.cards.spaceByType.dept} · ${t('个人')} ${dd.cards.spaceByType.personal}</div>
            <div class="accent" style="background:#059669"></div></div>
          <div class="stat-card"><div class="label">${t('智能体总量')}</div><div class="num" style="color:#2452e4">${dd.cards.agentTotal}</div>
            <div class="sub">${t('企业')} ${dd.cards.agentsBySpace.enterprise} · ${t('部门')} ${dd.cards.agentsBySpace.dept} · ${t('个人')} ${dd.cards.agentsBySpace.personal}</div>
            <div class="accent" style="background:#2452e4"></div></div>
          <div class="stat-card"><div class="label">${t('平台用户')}</div><div class="num" style="color:#7c3aed">${dd.cards.users}</div>
            <div class="sub">${t('管理员')} ${users.filter(u => u.role === 'admin').length} ${t('人')}</div>
            <div class="accent" style="background:#7c3aed"></div></div>
          <div class="stat-card"><div class="label">${t('7 日留存率')}</div><div class="num" style="color:#d97706">${dd.cards.retention}%</div>
            <div class="sub">${t('7 日内活跃用户最近一日仍活跃')}</div>
            <div class="accent" style="background:#d97706"></div></div>
        </div>
        <div class="grid-2" style="margin-top:16px">
          <div class="card" style="box-shadow:none;border:1px solid var(--border)"><h3>${t('活跃用户数')} <span class="sub">${t('近 7 天')}</span></h3><div class="chart-box"><canvas id="o1"></canvas></div></div>
          <div class="card" style="box-shadow:none;border:1px solid var(--border)"><h3>${t('用户总量趋势')} <span class="sub">${t('近 7 天')}</span></h3><div class="chart-box"><canvas id="o2"></canvas></div></div>
        </div>
        <div style="margin-top:16px">
          <h3>🗂 ${t('会话记录审计')} <span class="sub">${t('全平台最近 100 条会话')}</span></h3>
          <div class="table-wrap"><table class="tbl">
            <thead><tr><th>${t('会话')}</th><th>${t('所属智能体')}</th><th>${t('用户')}</th><th>${t('消息数')}</th><th>${t('最近活跃')}</th><th>${t('操作')}</th></tr></thead>
            <tbody>${dd.sessions.map(s => `
              <tr>
                <td>${esc(s.title || t('新会话'))}</td>
                <td>${s.agent_name ? '🤖 ' + esc(s.agent_name) : `<span class="tag gray">${t('首页助手')}</span>`}</td>
                <td><b>${esc(s.username)}</b></td>
                <td>${s.msg_count}</td>
                <td style="color:var(--text-3);font-size:12px">${esc(s.updated_at || '')}</td>
                <td><button class="btn link" data-view="${s.id}">${t('查看对话')}</button></td>
              </tr>`).join('')}
            </tbody>
          </table></div>
        </div>
      </div>`;
    const labels2 = dd.days.map(s => s.slice(5));
    lineChart(box.querySelector('#o1'), labels2, dd.activeSeries, '#059669');
    lineChart(box.querySelector('#o2'), labels2, dd.userSeries, '#7c3aed');

    box.querySelectorAll('[data-view]').forEach(b => b.onclick = async () => {
      const jj = await api(`/stats/sessions/${b.dataset.view}/messages`);
      modal({
        title: t('会话内容审计'),
        body: jj.data.map(m => `
          <div class="msg ${m.role === 'user' ? 'user' : 'bot'}" style="margin-bottom:14px">
            <div class="m-avatar">${m.role === 'user' ? 'Me' : 'AI'}</div>
            <div class="m-body"><div class="m-name">${m.role === 'user' ? t('用户') : t('智能体')} · ${esc(m.created_at)}${m.role === 'assistant' ? ` <button class="btn link" data-trace="${m.id}" style="font-size:11px;padding:0 4px">🔍 ${t('链路')}</button>` : ''}</div>
          <div class="m-bubble">${esc(m.content)}</div></div>
          </div>`).join('') || `<div class="empty-box">${t('无消息')}</div>`,
        wide: true,
        onMount(mask) { bindTrace(mask); },
      });
    });

    /** 链路追踪详情弹窗 */
    function bindTrace(scope) {
      scope.querySelectorAll('[data-trace]').forEach(b => b.onclick = async () => {
        let jj;
        try { jj = await api(`/stats/messages/${b.dataset.trace}/trace`); } catch (e) { toast(e.message, 'err'); return; }
        const td = jj.data;
        const toolCalls = td.tool_calls || [];
        const kbHits = td.kb_hits || [];
        const body = `
          <div class="grid-stats" style="grid-template-columns:repeat(4,1fr)">
            <div class="stat-card"><div class="label">${t('调用模式')}</div><div class="num" style="font-size:18px">${td.mode === 'dify' ? t('Dify 转发') : td.mode === 'real' ? t('真实模型') : td.mode}</div></div>
            <div class="stat-card"><div class="label">${t('模型')}</div><div class="num" style="font-size:18px">${esc(td.model || '-')}</div></div>
            <div class="stat-card"><div class="label">${t('耗时')}</div><div class="num" style="font-size:18px">${td.latency_ms} ms</div></div>
            <div class="stat-card"><div class="label">Token / Prompt</div><div class="num" style="font-size:18px">${td.tokens} / ${td.prompt_chars}${t('字')}</div></div>
          </div>
          <div class="card" style="box-shadow:none;border:1px solid var(--border);margin-top:12px">
            <h3 style="margin:0 0 8px">📚 ${t('知识库命中')}（${kbHits.length}）</h3>
            ${kbHits.length ? kbHits.map((h, i) => `
              <div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-bottom:6px">
                <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
                  <b>[${i + 1}] ${esc(h.file || h.kb || '-')}</b>
                  <span>${t('融合')} ${h.score} · BM25 ${h.bm25} · ${t('向量')} ${h.vec}</span>
                </div>
                <div style="font-size:12px;color:var(--text-2)">${esc(h.excerpt || '')}</div>
              </div>`).join('') || '' : `<div class="hint">${t('本轮未触发知识库检索')}</div>`}
          </div>
          <div class="card" style="box-shadow:none;border:1px solid var(--border);margin-top:12px">
            <h3 style="margin:0 0 8px">🔧 ${t('工具调用')}（${toolCalls.length}）</h3>
            ${toolCalls.length ? toolCalls.map(tc => `
              <div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-bottom:6px">
                <b style="font-size:13px">${esc(tc.name)}</b>
                <div style="font-size:12px;color:var(--text-2);margin-top:4px">${t('参数：')}${esc((tc.args || '').slice(0, 150))}</div>
                <div style="font-size:12px;margin-top:4px">${t('结果：')}${esc((tc.result || '').slice(0, 200))}</div>
              </div>`).join('') || '' : `<div class="hint">${t('本轮未调用工具')}</div>`}
          </div>
          ${td.blocked ? `<div class="hint" style="color:var(--danger)">⚠ ${t('输出脱敏词：')}${esc(td.blocked)}</div>` : ''}`;
        modal({ title: `${t('链路追踪详情（')}${esc(td.created_at || '')}）`, body, wide: true });
      });
    }
  } catch (e) {
    el.querySelector('#opsBox').innerHTML = `<div class="empty-box" style="padding:18px"><div class="big">⚠️</div>${esc(e.message)}</div>`;
  }

  const labels = d.days.map(s => s.slice(5));
  lineChart(el.querySelector('#c1'), labels, d.activeUsers, '#2452e4');
  lineChart(el.querySelector('#c2'), labels, d.tokensByDay, '#d97706');
  barChart(el.querySelector('#c3'), labels, d.agentGrowth, '#7c3aed');
}
