/** 我的设备（P5.27 本地桥配对与管理）+ A3 桌面 Agent 场景模板（2026-11-09）
 *  - 生成 6 位配对码（120s 有效，一次性）→ 在客户端「TeleAgent 智能体平台助手」安装后输入
 *  - 设备列表：在线状态（15s 心跳窗）/ 默认设备切换 / 解绑
 *  - 安装包下载（服务端 /api/localbridge/installer 提供的 zip）+ 安装引导
 *  - A3 桌面场景模板：从模板一键创建桌面 Agent + 开场白 + 工具 + 定时任务整套
 */
import { api } from '../api.js';
import { esc, toast, modal, confirmBox } from '../ui.js';
import { t } from '../i18n.js';

export async function render(box) {
  box.innerHTML = `
  <div class="page-head"><h2>🖥️ ${t('我的设备 · 本地能力')}</h2></div>
  <div class="grid-2">
    <div class="card" style="padding:22px">
      <h3 style="margin-bottom:6px">📦 ${t('安装客户端（Mac）')}</h3>
      <p style="color:var(--text-3);font-size:13px;line-height:1.8">${t('安装 MetaForge 客户端后，打开即是完整平台（对话/工作台/我的设备，登录一次免登录）；AI 可在您的授权下操作本机（白名单）：创建文件夹、打开应用、发送通知，操作前均需您在对话中逐次确认。')}<br>${t('支持 Windows 后续版本')}</p>
      <div style="display:flex;gap:10px;margin-top:14px;flex-wrap:wrap">
        <!-- BugFix（2026-12-07）：不用 <a download> 直链——安装包未就绪时接口 404，浏览器会把错误
             JSON 存成 installer.json（用户拿到个小文件莫名其妙）；改 fetch 探测+blob 下载，失败给人话提示 -->
        <button class="btn primary" id="dlDmgBtn">⬇️ ${t('下载安装包（Mac .dmg）')}</button>
        <button class="btn" id="dlZipBtn">${t('备用 .zip')}</button>
        <button class="btn" id="installGuideBtn">📖 ${t('安装引导')}</button>
      </div>
    </div>
    <div class="card" style="padding:22px">
      <h3 style="margin-bottom:6px">🔗 ${t('配对新设备')}</h3>
      <p style="color:var(--text-3);font-size:13px">${t('客户端首次打开会要求输入配对码；点击下方生成（120 秒内有效，一次性）')}</p>
      <div id="pairArea" style="margin-top:14px"><button class="btn primary" id="genCodeBtn">🔑 ${t('生成配对码')}</button></div>
    </div>
  </div>
  <div class="card" style="margin-top:18px;padding:22px">
    <h3 style="margin-bottom:10px">📱 ${t('已配对设备')}</h3>
    <div id="devList">${t('加载中…')}</div>
  </div>
  <!-- D2-3 桌面端升级通道（客户端自动更新） -->
  <div class="card" style="margin-top:18px;padding:22px">
    <h3 style="margin-bottom:10px">🛰️ ${t('客户端版本与更新')} <span class="sub">${t('助手将自动检查并安装新版本')}</span></h3>
    <div id="updateInfo">${t('加载中…')}</div>
  </div>
  <!-- D1-1 备份与回滚（端侧执行 V1） -->
  <div class="card" style="margin-top:18px;padding:22px">
    <h3 style="margin-bottom:10px">🛟 ${t('端侧改动与回滚')} <span class="sub">${t('本地写操作（file_write/file_patch）自动备份，可一键回滚')}</span></h3>
    <div id="backupList">${t('加载中…')}</div>
  </div>
  <!-- A3 桌面场景模板（2026-11-09） -->
  <div class="card" style="margin-top:18px;padding:22px">
    <h3 style="margin-bottom:10px">🚀 ${t('桌面场景模板')} <span class="sub">${t('基于本地桥能力的一键创建方案，无需任何配置即可使用')}</span></h3>
    <div id="desktopTemplates" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px">${t('加载场景模板…')}</div>
  </div>`;

  // 安装包下载（fetch 探测 + 流式进度 + blob 触发）——404/网络错误走人话提示，不再让浏览器吞下 installer.json。
  // 进度反馈（2026-12-07 v3）：40MB 包走公网约 1 分钟，静态"准备中"会被用户当成卡死
  //（用户实测反馈）；ReadableStream 分块计数实时更新按钮文案。Safari<14.1 等无流式 API 的浏览器
  // 降级为一次性 blob（无进度但功能等价）。
  async function downloadInstaller(fmt) {
    const FILENAME = fmt === 'zip' ? 'MetaForge.zip' : 'MetaForge.dmg';
    const LABEL = fmt === 'zip' ? t('备用 .zip') : '⬇️ ' + t('下载安装包（Mac .dmg）');
    const btn = box.querySelector(fmt === 'zip' ? '#dlZipBtn' : '#dlDmgBtn');
    if (!btn || btn.disabled) return; // 防重复点击
    btn.disabled = true;
    try {
      btn.textContent = '⏳ ' + t('准备中…');
      const res = await fetch('/api/localbridge/installer?fmt=' + (fmt || 'dmg'));
      if (!res.ok) {
        // 接口按 REST 错误码返回 JSON（404=未构建等）——读出来给人话
        let msg = t('下载失败（HTTP') + res.status + '）';
        try { const j = await res.json(); if (j && j.msg) msg = j.msg; } catch { }
        throw new Error(msg);
      }
      let blob;
      if (res.body && typeof res.body.getReader === 'function') {
        const total = +res.headers.get('Content-Length') || 0;
        const reader = res.body.getReader();
        const chunks = [];
        let loaded = 0;
        let lastPaint = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          loaded += value.length;
          const now = Date.now();
          if (now - lastPaint > 400) { // 400ms 节流重绘，避免高频 read 打爆 DOM
            lastPaint = now;
            btn.textContent = total
              ? `⬇️ ${t('下载中')} ${Math.min(99, Math.round(loaded / total * 100))}%（${(loaded / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)}MB）`
              : `⬇️ ${t('下载中')} ${(loaded / 1048576).toFixed(0)}MB`;
          }
        }
        blob = new Blob(chunks);
      } else {
        blob = await res.blob(); // 老浏览器降级：一次性读完（无进度反馈）
      }
      if (blob.size < 1024 * 100) throw new Error(t('安装包异常（体积过小），请联系管理员')); // DMG 应数十 MB，防御性校验
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = FILENAME;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      toast(t('下载完成') + '：' + FILENAME + `（${(blob.size / 1048576).toFixed(1)} MB）` + t('，请从 DMG 安装'));
    } catch (e) {
      toast(t('安装包暂不可用') + '：' + e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = LABEL;
    }
  }
  const dmgBtn = box.querySelector('#dlDmgBtn');
  if (dmgBtn) dmgBtn.onclick = () => downloadInstaller('dmg');
  const zipBtn = box.querySelector('#dlZipBtn');
  if (zipBtn) zipBtn.onclick = () => downloadInstaller('zip');

  // 生成配对码
  box.querySelector('#genCodeBtn').onclick = async () => {
    /* ... 原生成配对码逻辑不变 ... */
    try {
      const j = await api('/localbridge/paircode', { method: 'POST' });
      const { code, expires_in } = j.data;
      box.querySelector('#pairArea').innerHTML = `
        <div style="text-align:center;padding:16px;border:2px dashed var(--brand,#2452e4);border-radius:12px">
          <div style="font-size:13px;color:var(--text-3)">${t('在客户端安装后的配对窗口输入')}</div>
          <div style="font-size:44px;font-weight:700;letter-spacing:14px;color:var(--brand,#2452e4);margin:10px 0;font-family:ui-monospace,monospace">${esc(String(code))}</div>
          <div style="font-size:12px;color:var(--text-3)">${t('{n}s 内有效').replace('{n}', expires_in)} · <a href="javascript:;" id="regen">${t('重新生成')}</a></div>
        </div>`;
      const tick = setInterval(() => {
        const el = box.querySelector('#pairArea [style*="12px"]');
        if (!el || !box.isConnected) return clearInterval(tick);
      }, 1000);
      box.querySelector('#regen').onclick = () => { clearInterval(tick); render(box); };
      const poll = setInterval(async () => {
        if (!box.isConnected) return clearInterval(poll);
        try {
          const d = await api('/localbridge/devices');
          const found = (d.data || []).some(x => Date.now() - new Date(x.last_seen || 0).getTime() < 20000);
          if (found) {
            clearInterval(poll); clearInterval(tick);
            toast('🎉 配对成功！AI 现在可以（经您确认）操作这台设备', 'ok');
            loadDevs();
          }
        } catch { }
      }, 2500);
    } catch (e) { toast(e.message, 'err'); }
  };

  // 安装引导
  box.querySelector('#installGuideBtn').onclick = () => modal({
    title: `📖 ${t('安装引导（macOS）')}`,
    body: `<div style="font-size:13px;line-height:2;color:var(--text)">
      ${t('1️⃣ 点击「下载安装包（Mac .dmg）」，得到 MetaForge.dmg')}<br>
      ${t('2️⃣ 双击打开 dmg → 把 MetaForge.app 拖入旁边的 Applications 文件夹')}<br>
      ${t('3️⃣ 到「应用程序」打开 MetaForge（首次：右键 → 「打开」绕过未签名提示，仅需一次）')}<br>
      ${t('4️⃣ 主窗口即是完整平台（登录后即可对话/用工作台）；后台守护自动开机自启并弹出配对窗口')}<br>
      ${t('5️⃣ 回到本页点「生成配对码」，把 6 位数字输入客户端弹窗；桥接状态可在菜单「窗口 → 桥接状态面板」随时查看')}<br>
      ${t('6️⃣ 完成 ✅ 之后在对话里对 AI 说「帮我在桌面建个文件夹」试试')}<br><br>
      <span style="color:var(--text-3);font-size:12px">${t('权限边界：客户端仅执行白名单操作（建文件夹/开应用/列目录/发通知），每次高危操作都会在对话中弹确认卡。卸载：双击 dmg 里的「卸载.command」再把 .app 拖入废纸篓。')}<br>${t('架构说明：当前包为 Intel（x64）；Apple Silicon（M 系列）需在对应机器上运行 local-bridge/build-installer.sh 构建。')}</span></div>`,
    foot: `<button class="btn primary" data-close>${t('知道了')}</button>`,
    onMount(m, close) { m.querySelector('[data-close]').onclick = close; },
  });

  // A3 桌面场景模板加载
  loadTemplates();

  async function loadTemplates() {
    const el = box.querySelector('#desktopTemplates');
    try {
      const j = await api('/templates/desktop');
      const templates = j.data?.templates || [];
      if (!templates.length) {
        el.innerHTML = `<div style="grid-column:1/-1;padding:18px;text-align:center;color:var(--text-3);font-size:13px">${t('暂无桌面场景模板——请先安装客户端并完成配对。')}</div>`;
        return;
      }
      el.innerHTML = templates.map(tpl => `
        <div class="card" style="padding:16px;display:flex;flex-direction:column;gap:10px;cursor:default">
          <div style="display:flex;align-items:center;gap:8px">
            <span style="font-size:28px">${esc(tpl.icon || '🚀')}</span>
            <div><b>${esc(t(tpl.title))}</b><br><span class="tag gray" style="font-size:11px">${esc(t(tpl.category || '通用'))}</span></div>
          </div>
          <p style="font-size:12px;color:var(--text-3);line-height:1.6;flex:1">${esc(t(tpl.description || ''))}</p>
          <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px">
            ${(tpl.operations || []).map(op => `<span class="tag gray" style="font-size:10px">${esc(op)}</span>`).join('')}
          </div>
          <button class="btn primary sm" data-create-template="${tpl.id}" style="margin-top:auto">${t('一键创建')}</button>
        </div>`).join('');

      el.querySelectorAll('[data-create-template]').forEach(b => b.onclick = async () => {
        const tpl = templates.find(x => x.id === b.dataset.createTemplate);
        if (!tpl) return;
        if (!(await confirmBox(t('确定创建「{name}」桌面场景智能体？创建后将自动完成：智能体创建 + 开场白配置 + 定时任务设置。后续可在「智能体」页编辑或调整。').replace('{name}', tpl.title)))) return;
        try {
          // 创建智能体（使用模板中的 prompt/工具/开场白）
          const agent = await api('/agents', {
            method: 'POST',
            body: {
              name: tpl.title + t('（桌面场景）'),
              description: tpl.description,
              prompt: tpl.prompt,
              tools: ['local_exec'],
              opening: t('我已就绪，请告诉我需要做什么。'),
              opening_questions: [],
            },
          });
          if (agent.code !== 0) { toast(t('创建智能体失败：') + (agent.msg || t('未知错误')), 'err'); return; }
          const agentId = agent.data.id;

          // 如果模板有定时任务 cron 表达式，创建定时任务
          if (tpl.default_cron) {
            const task = await api('/tasks', {
              method: 'POST',
              body: {
                name: tpl.title + '（定时）',
                target_id: agentId,
                exec_type: 'cron',
                cron: tpl.default_cron,
                params: JSON.stringify({ agent_id: agentId }),
              },
            });
            if (task.code !== 0) {
              toast(t('已创建智能体，定时任务创建失败：') + (task.msg || t('未知错误')), 'err');
            } else {
              toast(t('🎉 已创建「{name}」智能体，并设置了定时任务').replace('{name}', tpl.title) + `（${tpl.default_cron}）`, 'ok');
            }
          } else {
            toast(t('🎉 已创建「{name}」智能体。在对话中召唤即可使用！').replace('{name}', tpl.title), 'ok');
          }
        } catch (e) {
          toast('创建失败：' + e.message, 'err');
        }
      });
    } catch (e) {
      el.innerHTML = `<div style="grid-column:1/-1;padding:14px;color:var(--danger,#dc2626)">${esc('加载桌面场景模板失败：' + e.message)}</div>`;
    }
  }

  async function loadDevs() {
    const el = box.querySelector('#devList');
    try {
      const j = await api('/localbridge/devices');
      const rows = j.data || [];
      if (!rows.length) {
        el.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-3);font-size:13px">${t('还没有已配对设备——安装客户端并配对后，AI 即可（经您确认）操作您的电脑')}</div>`;
        return;
      }
      const TIER_LABEL = { readonly: '🔒 只读档', standard: '✏️ 标准档', full: '🔓 全权档' };
      el.innerHTML = `<table class="table"><thead><tr>
        <th>${t('设备')}</th><th>${t('系统')}</th><th>${t('状态')}</th><th>${t('默认')}</th><th>${t('权限档位')}</th><th>${t('最近心跳')}</th><th></th>
      </tr></thead><tbody>${rows.map(d => `
        <tr>
          <td><b>${esc(d.device_name || t('未命名'))}</b></td>
          <td style="font-size:12px;color:var(--text-3)">${esc(d.platform || '—')}</td>
          <td>${d.online ? `<span class="tag green">● ${t('在线')}</span>` : `<span class="tag gray">○ ${t('离线')}</span>`}</td>
          <td>${d.is_default ? `<span class="tag blue">${t('默认')}</span>` : ''}</td>
          <td>
            <select data-tier="${d.id}" class="input" style="font-size:12px;padding:3px 6px">
              ${['readonly', 'standard', 'full'].map(tv => `<option value="${tv}" ${((d.permission_tier || 'standard') === tv) ? 'selected' : ''}>${TIER_LABEL[tv]}</option>`).join('')}
            </select>
          </td>
          <td style="font-size:12px;color:var(--text-3)">${esc(d.last_seen || '—')}</td>
          <td style="white-space:nowrap">
            ${d.is_default ? '' : `<button class="btn sm" data-def="${d.id}">${t('设默认')}</button> `}
            <button class="btn sm" style="color:var(--danger,#dc2626)" data-unbind="${d.id}">${t('解绑')}</button>
          </td>
        </tr>`).join('')}</tbody></table>
        <p style="font-size:12px;color:var(--text-3);margin-top:10px;line-height:1.7">${t('档位说明：只读档=查看类（列目录/读文件/截图/窗口）；标准档=常规写（建文件夹/写文件，写前自动备份）；全权档=键鼠注入/终端/运行 Python。改档即时生效。')}</p>`;
      el.querySelectorAll('[data-tier]').forEach(sel => sel.onchange = async () => {
        try { await api(`/localbridge/devices/${sel.dataset.tier}/tier`, { method: 'POST', body: { tier: sel.value } }); toast(t('已更新权限档位'), 'ok'); }
        catch (e) { toast(e.message, 'err'); loadDevs(); }
      });
      el.querySelectorAll('[data-def]').forEach(b => b.onclick = async () => {
        try { await api(`/localbridge/devices/${b.dataset.def}/default`, { method: 'POST' }); toast('已设为默认设备', 'ok'); loadDevs(); } catch (e) { toast(e.message, 'err'); }
      });
      el.querySelectorAll('[data-unbind]').forEach(b => b.onclick = async () => {
        if (!(await confirmBox('解绑后该设备将无法再被 AI 操作，确定？'))) return;
        try { await api(`/localbridge/devices/${b.dataset.unbind}`, { method: 'DELETE' }); toast('已解绑', 'ok'); loadDevs(); } catch (e) { toast(e.message, 'err'); }
      });
    } catch (e) {
      el.innerHTML = `<div style="padding:14px;color:var(--danger,#dc2626)">${esc(e.message)}</div>`;
    }
  }
  loadDevs();
  loadBackups();
  loadUpdateInfo();
  const refresh = setInterval(() => { if (!box.isConnected) return clearInterval(refresh); loadDevs(); loadBackups(); }, 15000);

  async function loadUpdateInfo() {
    const el = box.querySelector('#updateInfo');
    if (!el) return;
    try {
      const j = await api('/localbridge/version?current=0.0.0&channel=stable');
      const d = j.data || {};
      if (!d.latest) {
        el.innerHTML = `<div style="padding:12px;color:var(--text-3);font-size:13px">${t('平台暂未发布客户端版本。安装并配对后，助手会自动保持最新。')}</div>`;
        return;
      }
      const latest = d.release || {};
      el.innerHTML = `<div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
        <span class="tag blue" style="font-size:13px">${t('最新版本')} ${esc(d.latest)}</span>
        ${latest.mandatory ? `<span class="tag red">${t('强制更新')}</span>` : ''}
        <span style="font-size:12px;color:var(--text-3)">${esc(latest.platform || 'any')}/${esc(latest.arch || 'any')} · ${esc(latest.channel || 'stable')}</span>
        <span style="font-size:12px;color:var(--text-3)">${esc((latest.notes || '').slice(0, 80))}</span>
      </div>
      <!-- 2026-12-09 下载入口收敛：版本卡片不再放重复的「下载」按钮，下载统一走上方的「安装客户端（Mac）」卡片 -->
      <p style="font-size:12px;color:var(--text-3);margin-top:10px;line-height:1.7">${t('安装或更新安装包，请使用上方「安装客户端（Mac）」卡片中的下载按钮（.dmg 主包 / .zip 备用）。')}<br>${t('助手（本地桥）启动后会自动比对版本、校验包完整性并原子替换，成功后自动重启生效；更新结果可在后台「桌面端升级」页查看。')}</p>`;
    } catch (e) {
      el.innerHTML = `<div style="padding:12px;color:var(--danger,#dc2626);font-size:13px">${esc(e.message)}</div>`;
    }
  }

  async function loadBackups() {
    const el = box.querySelector('#backupList');
    if (!el) return;
    try {
      const j = await api('/localbridge/backups');
      const rows = j.data || [];
      if (!rows.length) {
        el.innerHTML = `<div style="padding:16px;text-align:center;color:var(--text-3);font-size:13px">${t('暂无端侧写操作记录——AI 在您电脑上写入/修改文件后，这里会出现可回滚的备份。')}</div>`;
        return;
      }
      el.innerHTML = `<table class="table"><thead><tr>
        <th>${t('时间')}</th><th>${t('操作')}</th><th>${t('文件')}</th><th>${t('变更')}</th><th>${t('状态')}</th><th></th>
      </tr></thead><tbody>${rows.map(b => `
        <tr>
          <td style="font-size:12px;color:var(--text-3)">${esc(b.created_at || '')}</td>
          <td style="font-size:12px">${esc(b.op || '')}</td>
          <td style="font-size:12px">${esc((b.path || '').replace(/^.*[\\/]/, '') || b.path || '')}</td>
          <td>${b.change === 'created' ? `<span class="tag blue">${t('新建')}</span>` : `<span class="tag gray">${t('修改')}</span>`}</td>
          <td>${b.status === 'active' ? `<span class="tag green">${t('可回滚')}</span>` : `<span class="tag gray">${esc(b.status)}</span>`}</td>
          <td>${b.status === 'active' ? `<button class="btn sm" data-rollback="${b.id}">↩️ ${t('回滚')}</button>` : ''}</td>
        </tr>`).join('')}</tbody></table>`;
      el.querySelectorAll('[data-rollback]').forEach(btn => btn.onclick = async () => {
        if (!(await confirmBox(t('确定将文件回滚到该备份版本？回滚任务将下发到对应设备执行。')))) return;
        try { await api(`/localbridge/backups/${btn.dataset.rollback}/rollback`, { method: 'POST' }); toast(t('回滚任务已下发，稍候设备执行'), 'ok'); loadBackups(); }
        catch (e) { toast(e.message, 'err'); }
      });
    } catch (e) {
      el.innerHTML = `<div style="padding:14px;color:var(--danger,#dc2626)">${esc(e.message)}</div>`;
    }
  }
}
