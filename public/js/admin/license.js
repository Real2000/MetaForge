/**
 * 后台-License 授权管理（V3 商业授权 2026-12-03）
 * - 授权状态卡：买断（永久+维保）/ 包周期订阅（到期+14 天宽限）/ 试用 / 社区版
 * - 上传 license.json 一键激活（服务端验签通过才落盘，热加载即时生效）
 * - 本机指纹（hostname/域名）：复制给签发方立证或配好域名后重载，域名绑定校验即时生效
 * - 说明：私钥只在签发机，本页只负责「收货验货上架」——导入失败原因明确可自助修正
 */
import { api, getUser } from '../api.js';
import { esc, toast } from '../ui.js';
import { t } from '../i18n.js';

const TYPE_BADGE = {
  perpetual: { label: '买断（永久）', color: '#059669', bg: '#ecfdf5' },
  subscription: { label: '包周期订阅', color: '#2452e4', bg: '#eff6ff' },
  trial: { label: '试用', color: '#d97706', bg: '#fffbeb' },
};

export async function render(el) {
  const me = getUser() || {};
  if (me.role !== 'admin') { el.innerHTML = `<div class="empty-box">${t('仅管理员可访问')}</div>`; return; }

  el.innerHTML = `
  <style>
    .lic-page{padding:18px 22px;max-width:960px;margin:0 auto}
    .lic-card{background:var(--card,#fff);border:1px solid var(--border,#e5e7eb);border-radius:12px;padding:16px 18px;margin-bottom:14px}
    .lic-row{display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px dashed var(--border,#eef0f3);font-size:13px;flex-wrap:wrap}
    .lic-row:last-child{border-bottom:none}
    .lic-row .k{width:110px;color:var(--text-3,#9ca3af);flex-shrink:0}
    .lic-row .v{font-weight:600;color:var(--text,#111827);word-break:break-all}
    .lic-hint{font-size:12px;color:var(--text-3,#9ca3af);line-height:1.8;margin:8px 0}
    .lic-hint code{background:var(--surface-2,#f3f4f6);border-radius:4px;padding:1px 5px;font-size:11px}
    .lic-fp{font-family:ui-monospace,monospace;font-size:12.5px;background:var(--surface-2,#f3f4f6);border-radius:6px;padding:3px 8px}
    .lic-banner{padding:10px 14px;border-radius:10px;font-size:13px;margin-bottom:14px;display:none}
  </style>
  <div class="lic-page">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
      <h2 style="margin:0;font-size:18px">📜 ${t('License 授权')}</h2>
      <div style="flex:1"></div>
      <button class="btn" id="licReload">🔄 ${t('热重载')}</button>
    </div>
    <div class="lic-banner" id="licBanner"></div>
    <div class="lic-card" id="licStatus">⏳ ${t('加载中…')}</div>

    <div class="lic-card" id="licDrop">
      <div style="font-size:14px;font-weight:700;margin-bottom:6px">⬆️ ${t('上传 License 激活')}</div>
      <div class="lic-hint">${t('选择供应商签发的 license.json（服务端验签通过才会落盘并即时生效；验签失败不会覆盖现有授权）。批量/离线部署也可把文件直接放到')} <code>data/license.json</code> ${t('后点「热重载」。')}</div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <!-- 兼容性设计（2026-12-04）：不用 JS 模拟点击隐藏 input（部分浏览器/WebView 会拦截），
             改为透明文件输入框直接覆盖按钮——用户点击落在真实 input 上，走浏览器原生文件选择 -->
        <span class="btn primary sm" id="licPickBtn" style="position:relative;overflow:hidden">
          📁 ${t('选择 license.json 文件')}
          <input type="file" id="licFile" accept=".json,application/json" aria-label="${t('选择 license.json 文件')}"
            style="position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;font-size:100px">
        </span>
        <span class="lic-hint" style="margin:0">${t('或直接拖拽文件到本卡片')}</span>
      </div>
      <div style="margin-top:12px;border-top:1px dashed #eef0f3;padding-top:10px">
        <div class="lic-hint" style="margin:0 0 6px">${t('文件选择框未弹出时（部分浏览器对文件选择有限制），可用文本粘贴激活：用文本编辑器打开 license.json，复制全部内容粘贴到下方。')}</div>
        <textarea id="licPaste" class="input" rows="4" placeholder='{"customer":"...","edition":"...","signature":"..."}' style="width:100%;box-sizing:border-box;font-family:ui-monospace,monospace;font-size:11px"></textarea>
        <button class="btn" id="licPasteBtn" style="margin-top:8px">📋 ${t('粘贴激活')}</button>
      </div>
    </div>

    <div class="lic-card">
      <div style="font-size:14px;font-weight:700;margin-bottom:6px">🖥️ ${t('本机指纹（绑定用）')}</div>
      <div class="lic-hint">${t('私有化买断默认绑定域名（防一套授权装多台）。把指纹发给供应商签发，或先配置对外域名再签发——域名配置后绑定校验即时生效。')}</div>
      <div class="lic-row"><span class="k">${t('主机名')}</span><span class="v lic-fp" id="fpHost">-</span></div>
      <div class="lic-row"><span class="k">${t('对外域名')}</span><span class="v lic-fp" id="fpDomain">-</span>
        <button class="btn sm" id="fpCopy" style="margin-left:auto">📋 ${t('复制指纹')}</button></div>
      <div style="display:flex;gap:8px;margin-top:10px">
        <input class="input" id="fpInput" placeholder="metaforge.customer.com" style="flex:1;font-family:ui-monospace,monospace">
        <button class="btn primary" id="fpSave">${t('保存域名')}</button>
      </div>
    </div>

    <div class="lic-hint" style="padding:0 4px">
      💡 ${t('授权模式说明：')}<b>${t('私有化买断')}</b>${t('——一次性购买永久使用，含维保期（期内免费升级新版本；维保到期后功能永久可用，升级需续订维保）；')}<b>${t('包周期订阅')}</b>${t('——按年/月付费，到期后 14 天宽限，宽限结束降级社区版。')}
    </div>
  </div>`;

  let unlicensed = null;

  function typeBadge(cur) {
    const b = TYPE_BADGE[cur.license_type] || { label: t('社区版'), color: '#6b7280', bg: '#f3f4f6' };
    return `<span style="display:inline-block;padding:2px 10px;border-radius:99px;font-size:12px;font-weight:700;color:${b.color};background:${b.bg}">${b.label}</span>`;
  }

  function daysText(cur) {
    if (cur.license_type === 'perpetual') return t('永久有效');
    if (cur.days_left == null) return '-';
    if (cur.grace) return `<span style="color:#d97706">${t('已到期，宽限至')} ${esc(cur.grace_ends || '')}</span>`;
    return `${cur.days_left} ${t('天')}`;
  }

  function renderStatus(cur) {
    const box = el.querySelector('#licStatus');
    const banner = el.querySelector('#licBanner');
    if (cur.grace) {
      banner.style.display = 'block'; banner.style.background = '#fffbeb'; banner.style.color = '#b45309';
      banner.textContent = `⚠️ ${t('订阅已到期，当前处于 14 天宽限期（至')} ${cur.grace_ends || ''}${t('），请尽快续费，宽限结束将降级社区版')}`;
    } else if (cur.licensed && cur.license_type === 'perpetual' && cur.upgrade_allowed === false) {
      banner.style.display = 'block'; banner.style.background = '#eff6ff'; banner.style.color = '#1d4ed8';
      banner.textContent = `ℹ️ ${t('维保期已过：当前版本可永久使用，升级新版本需续订维保服务')}`;
    } else { banner.style.display = 'none'; }
    const rows = [
      [`${t('当前版本')}`, `${esc(cur.name || '')} ${typeBadge(cur)}`],
      ...(cur.licensed ? [
        [t('客户'), esc(cur.customer || '-')],
        [t('到期'), cur.license_type === 'perpetual' ? t('永久（买断）') : esc(cur.expires_at || '-')],
        [t('剩余') , daysText(cur)],
        ...(cur.license_type === 'perpetual' ? [[t('维保至'), `${esc(cur.maintenance_until || t('未限制'))}${cur.maintenance_days_left != null ? `（${t('剩余')} ${cur.maintenance_days_left} ${t('天')}）` : ''}`, ], [t('升级资格'), cur.upgrade_allowed ? `✅ ${t('维保内，可升级新版本')}` : `🔒 ${t('维保外，升级需续订维保')}`]] : []),
        ...(cur.limits && typeof cur.limits === 'object' ? [[t('数量限额'), Object.entries(cur.limits).map(([k, v]) => `${esc(k)}=${esc(String(v))}`).join('、')]] : []),
        [t('License 编号'), esc(cur.license_key || '-')],
        ...(cur.bind_matched ? [[t('绑定命中'), esc(cur.bind_matched)] ] : []),
      ] : [[t('状态'), t('未激活 License（社区版）')], ...(cur.reason && cur.reason !== 'missing' ? [[t('降级原因'), esc(cur.reason)]] : [])]),
    ];
    box.innerHTML = rows.map(([k, v]) => `<div class="lic-row"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');
  }

  async function load() {
    try {
      const j = await api('/edition');
      unlicensed = j.data;
      renderStatus(unlicensed);
    } catch (e) { el.querySelector('#licStatus').textContent = e.message; }
    try {
      const f = await api('/edition/fingerprint');
      el.querySelector('#fpHost').textContent = f.data.host || '-';
      el.querySelector('#fpDomain').textContent = f.data.domain || t('（未配置）');
      el.querySelector('#fpInput').value = f.data.domain || '';
    } catch { /* 指纹接口失败不阻塞状态展示 */ }
  }

  el.querySelector('#licReload').onclick = async () => {
    try { const j = await api('/edition/reload', { method: 'POST' }); toast(t('已热重载')); renderStatus(j.data); }
    catch (e) { toast(e.message, 'err'); }
  };

  el.querySelector('#fpSave').onclick = async () => {
    const domain = el.querySelector('#fpInput').value.trim();
    if (!domain) return toast(t('请输入域名'), 'err');
    try {
      const j = await api('/edition/fingerprint', { method: 'POST', body: { domain } });
      toast(t('已保存，绑定校验即时生效'));
      el.querySelector('#fpDomain').textContent = j.data.domain || domain;
      // 域名变更可能改变绑定校验结果 → 热重载刷新授权状态
      const r = await api('/edition/reload', { method: 'POST' }); renderStatus(r.data);
    } catch (e) { toast(e.message, 'err'); }
  };

  el.querySelector('#fpCopy').onclick = async () => {
    const host = el.querySelector('#fpHost').textContent;
    const domain = el.querySelector('#fpDomain').textContent;
    const text = (domain && domain !== t('（未配置）')) ? `domain:${domain}` : `host:${host}`;
    try { await navigator.clipboard.writeText(text); toast(t('已复制') + '：' + text); }
    catch { toast(text, 'info'); }
  };

  /** 统一提交入口：文件选择 / 拖拽 / 文本粘贴三条通道共用（服务端验签+落盘+热加载） */
  async function submitLicenseText(text) {
    let license;
    try { license = JSON.parse(text); } catch { return toast(t('内容不是合法 JSON'), 'err'); }
    try {
      const j = await api('/edition/upload', { method: 'POST', body: { license } });
      toast(j.msg || t('已激活'));
      renderStatus(j.data);
      el.querySelector('#licPaste').value = '';
    } catch (e) { toast(e.message, 'err'); }
  }

  // 文件按钮：input 透明覆盖后点击即为原生文件选择，无需 JS 转触发。
  // 兜底引导：若约 0.9 秒后仍无文件（且窗口未因系统文件框失焦），说明本环境大概率拦截了文件选择器，
  // 立即提示并聚焦「粘贴激活」通道——避免用户点了没反应、不知道下一步怎么办。
  const fileInput = el.querySelector('#licFile');
  fileInput.addEventListener('click', () => {
    let blurred = false;
    const onBlur = () => { blurred = true; };
    window.addEventListener('blur', onBlur, { once: true });
    setTimeout(() => {
      window.removeEventListener('blur', onBlur);
      if (blurred || fileInput.files.length) return;
      toast(t('未选择文件。如果文件选择框没有弹出，请用下方「粘贴激活」：文本编辑器打开 license.json → 全选复制 → 粘贴到框内 → 点「粘贴激活」'), 'info');
      const paste = el.querySelector('#licPaste');
      paste.style.outline = '2px solid #2452e4';
      setTimeout(() => { paste.style.outline = ''; }, 2600);
      paste.focus();
    }, 900);
  });
  fileInput.onchange = async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    try { await submitLicenseText(await file.text()); }
    catch { toast(t('读取文件失败，请改用下方「粘贴激活」'), 'err'); }
    ev.target.value = ''; // 允许重复选择同一文件重试
  };
  el.querySelector('#licPasteBtn').onclick = () => {
    const text = el.querySelector('#licPaste').value.trim();
    if (!text) return toast(t('请先粘贴 License 内容'), 'err');
    submitLicenseText(text);
  };
  // 拖拽上传：部分应用内浏览器不弹文件对话框，但拖拽经常仍可用
  const drop = el.querySelector('#licDrop');
  drop.ondragover = (ev) => { ev.preventDefault(); drop.style.borderColor = '#2452e4'; };
  drop.ondragleave = () => { drop.style.borderColor = ''; };
  drop.ondrop = async (ev) => {
    ev.preventDefault(); drop.style.borderColor = '';
    const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (!file) return;
    await submitLicenseText(await file.text());
  };

  await load();
}
