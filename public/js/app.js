/** Hash 路由 + 双布局（前台/后台）+ 语言切换 */
import { api, getToken, getUser, logout, setLogin } from './api.js';
import { esc, toast, modal, confirmBox, mountPwdToggles } from './ui.js';
import { t, getLang, setLang } from './i18n.js';

// <html lang> 跟随界面语言（P3 多语言）
document.documentElement.lang = getLang() === 'en' ? 'en' : 'zh-CN';

// 主题机制（2026-12-15 全端适配补齐）：auto（跟随系统）/ light / dark 三档
// localStorage 记忆用户选择；auto 时由 CSS @media prefers-color-scheme 接管
const THEME_KEY = 'ap_theme';
function getTheme() { try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch { return 'auto'; } }
function setTheme(v) { try { localStorage.setItem(THEME_KEY, v); } catch { } }
function applyTheme(theme) {
  if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
}
// 启动时立即应用（防闪白——CSS 变量在首屏前就位）
applyTheme(getTheme());

// 路由层 destroy 生命周期：页面模块 render() 可返回 { destroy }，切页时统一清理（防 monitor 轮询/canvas 监听器泄漏）
let currentDestroy = null;

const routes = {
  '/login': { page: () => import('./login.js'), layout: 'none' },
  '/home': { page: () => import('./front/home.js'), layout: 'front', title: '前台首页' },
  '/agents': { page: () => import('./front/agents.js'), layout: 'front', title: '智能体' },
  '/square': { page: () => import('./front/square.js'), layout: 'front', title: '智能体广场' },
  '/skills': { redirect: '/skills-market' }, // P3-2 融合（2026-11-06）：原独立技能页并入市场页技能资产 tab——旧链接/书签重定向兼容
  '/skills-market': { page: () => import('./front/market.js'), layout: 'front', title: '技能市场' }, // P3-2 融合：五区聚合（内置工具+技能CRUD+模版+MCP+异构）
  '/models': { page: () => import('./front/models.js'), layout: 'front', title: '我的模型' },
  '/chat': { page: () => import('./front/chat.js'), layout: 'chat', title: '智能体对话' },
  '/knowledge': { page: () => import('./front/knowledge.js'), layout: 'front', title: '知识库' },
  '/connectors': { page: () => import('./front/connectors.js'), layout: 'front', title: '连接器广场' }, // D2-4 MCP 与连接器广场
  '/tasks': { page: () => import('./front/tasks.js'), layout: 'front', title: '任务管理' },
  '/help': { page: () => import('./front/help.js'), layout: 'front', title: '帮助中心' },
  '/pricing': { page: () => import('./front/pricing.js'), layout: 'none', title: '套餐与定价', public: true },
  '/billing': { page: () => import('./front/billing.js'), layout: 'front', title: '账单与发票', public: true },
  '/insights': { page: () => import('./front/insights.js'), layout: 'front', title: '使用分析', public: true },
  '/devices': { page: () => import('./front/devices.js'), layout: 'front', title: '我的设备' },
  '/admin/dashboard': { page: () => import('./admin/dashboard.js'), layout: 'admin', title: '数据看板', admin: true },
  '/admin/agents': { page: () => import('./admin/agents.js'), layout: 'admin', title: '智能体管理', admin: true },
  '/admin/users': { page: () => import('./admin/users.js'), layout: 'admin', title: '用户管理', admin: true },
  '/admin/tenants': { page: () => import('./admin/tenants.js'), layout: 'admin', title: '租户与平台运维', admin: true }, // MT-09/10 平台超管专属
  '/admin/departments': { page: () => import('./admin/departments.js'), layout: 'admin', title: '组织架构', admin: true }, // P0-3b 组织架构管理页
  '/admin/sso': { page: () => import('./admin/sso.js'), layout: 'admin', title: 'SSO 企业登录', admin: true }, // P1-1b SSO 配置页
  '/admin/studio': { page: () => import('./admin/studio.js'), layout: 'none', title: '智能体编排' }, // P3：协作者（非管理员）可进入，页面内经详情接口鉴权
  '/admin/knowledge': { page: () => import('./admin/knowledge.js'), layout: 'admin', title: '知识库管理', admin: true },
  '/admin/memories': { page: () => import('./admin/memories.js'), layout: 'admin', title: '记忆管理', admin: true }, // P1-5 记忆管理页
  '/admin/access': { page: () => import('./admin/access.js'), layout: 'admin', title: '接入管理', admin: true },
  '/admin/models': { page: () => import('./admin/models.js'), layout: 'admin', title: '模型接入', admin: true },
  '/admin/secrets': { page: () => import('./admin/secrets.js'), layout: 'admin', title: '密钥管理', admin: true },
  '/admin/security': { page: () => import('./admin/security.js'), layout: 'admin', title: '安全合规', admin: true },
  '/admin/review': { page: () => import('./admin/review.js'), layout: 'admin', title: '审核中心', admin: true }, // P0 审核中心
  '/admin/events': { page: () => import('./admin/events.js'), layout: 'admin', title: '事件中心', admin: true }, // P1 事件中心
  '/admin/mcp': { page: () => import('./admin/mcp.js'), layout: 'admin', title: 'MCP 服务', admin: true },
  '/admin/quota': { page: () => import('./admin/quota.js'), layout: 'admin', title: '用量与配额', admin: true },
  '/admin/payment': { page: () => import('./admin/payment.js'), layout: 'admin', title: '租户账单与订阅', admin: true }, // MT-11/13
  '/admin/license': { page: () => import('./admin/license.js'), layout: 'admin', title: 'License 授权', admin: true }, // V3 商业授权：状态/上传激活/绑定指纹
  '/admin/bridge': { page: () => import('./admin/bridge.js'), layout: 'admin', title: '桌面端升级', admin: true }, // D2-3 桌面端升级通道
  '/admin/feedback': { page: () => import('./admin/feedback.js'), layout: 'admin', title: '意见反馈', admin: true },
};

const frontNav = [
  { href: '#/home', ic: '🏠', label: '前台首页' },
  { href: '#/agents', ic: '🤖', label: '智能体' },
  { href: '#/square', ic: '🛍️', label: '广场' },
  { href: '#/skills-market', ic: '🛒', label: '技能市场' }, // P3-2 融合：原「技能」「技能市场」两入口合为一（技能 CRUD 在市场页技能资产 tab）
  { href: '#/models', ic: '🧩', label: '我的模型' },
  { href: '#/knowledge', ic: '📚', label: '知识库' },
  // 「创作资产」（D1-3）与「代码检索」（D2-1）菜单入口按用户要求移除（2026-12-03）——
  // 路由与后端能力保留（深链可达、数据无损），恢复时把对应行加回 frontNav 即可
  { href: '#/connectors', ic: '🔌', label: '连接器广场' }, // D2-4
  { href: '#/tasks', ic: '⏰', label: '任务管理' },
  { href: '#/devices', ic: '🖥️', label: '我的设备' },
  { href: '#/insights', ic: '📈', label: '使用分析' },
  { href: '#/billing', ic: '🧾', label: '账单与发票' },
  { href: '#/help', ic: '❓', label: '帮助中心' },
];
const adminNav = [
  { href: '#/admin/dashboard', ic: '📊', label: '数据看板' },
  { href: '#/admin/agents', ic: '🤖', label: '智能体管理' },
  { href: '#/admin/users', ic: '👥', label: '用户管理' },
  { href: '#/admin/tenants', ic: '🏢', label: '租户与平台运维', pa: true }, // MT-09/10 仅平台超管可见
  { href: '#/admin/departments', ic: '🏢', label: '组织架构' },
  { href: '#/admin/sso', ic: '🔐', label: 'SSO 企业登录' },
  { href: '#/admin/knowledge', ic: '📚', label: '知识库管理' },
  { href: '#/admin/memories', ic: '🧠', label: '记忆管理' },
  { href: '#/admin/access', ic: '🔌', label: '接入管理' },
  { href: '#/admin/mcp', ic: '🧩', label: 'MCP 服务' },
  { href: '#/admin/models', ic: '🧠', label: '模型接入' },
  { href: '#/admin/secrets', ic: '🔐', label: '密钥管理' },
  { href: '#/admin/security', ic: '🛡️', label: '安全合规' },
  { href: '#/admin/review', ic: '📋', label: '审核中心' },
  { href: '#/admin/events', ic: '📡', label: '事件中心' },
  { href: '#/admin/quota', ic: '💳', label: '用量与配额' },
  { href: '#/admin/payment', ic: '🧾', label: '租户账单与订阅' }, // MT-11/13 租户账单 + 支付订阅闭环
  { href: '#/admin/license', ic: '📜', label: 'License 授权' }, // V3 商业授权（买断/订阅/绑定）
  { href: '#/admin/bridge', ic: '🛰️', label: '桌面端升级' }, // D2-3
  { href: '#/admin/feedback', ic: '💬', label: '意见反馈' },
];

function renderNav(list, currentPath) {
  const u = getUser() || {};
  // nav-txt 包装：折叠态（64px 图标栏）下仅隐藏文字保留图标，title 兼作折叠态 tooltip
  return list.filter(n => !n.pa || u.platform_admin).map(n => `<a class="nav-item ${currentPath.startsWith(n.href.slice(1)) ? 'active' : ''}" href="${n.href}" title="${t(n.label)}"><i class="ic">${n.ic}</i><span class="nav-txt">${t(n.label)}</span></a>`).join('');
}

/** 语言+主题切换按钮（顶栏与对话页侧栏共用） */
function prefToggleHTML() {
  const theme = getTheme();
  const themeIcon = theme === 'dark' ? '🌙' : theme === 'light' ? '☀️' : '🖥️';
  return `<button class="btn sm" id="langBtn" title="${t('切换中英文 / Switch language')}">${getLang() === 'en' ? 'EN' : '中'}</button>
    <button class="btn sm" id="themeBtn" title="${t('切换深色/浅色模式 / Toggle dark mode')}">${themeIcon}</button>`;
}
function mountPrefToggles() {
  const lb = document.getElementById('langBtn');
  if (lb) lb.onclick = () => { setLang(getLang() === 'en' ? 'zh' : 'en'); location.reload(); };
  // 主题切换：cycle auto → light → dark → auto
  const tb = document.getElementById('themeBtn');
  if (tb) tb.onclick = () => {
    const cur = getTheme();
    const next = cur === 'auto' ? 'light' : cur === 'light' ? 'dark' : 'auto';
    setTheme(next);
    applyTheme(next);
    location.reload();
  };
}

/* ---------------- B·侧边栏收起（2026-12-08 对齐 TeleAgent 客户端壳） ---------------- */
/** 折叠态读取：localStorage 记忆（front/admin/chat 三布局统一）；隐私模式等异常场景按展开处理 */
function isSidebarFolded() {
  try { return localStorage.getItem('ap_sidebar_folded') === '1'; } catch { return false; }
}

/** 侧栏头部（logo + 折叠按钮）：折叠态直接写进初始 HTML——避免每次路由切换先闪一帧宽栏再收起 */
function sideHeadHTML(folded) {
  const label = t(folded ? '展开侧边栏' : '收起侧边栏');
  return `<div class="side-head">
    <a class="logo" href="#/home" title="${t('MetaForge')}"><span class="mark">M</span><span class="logo-txt">${t('MetaForge')}</span></a>
    <button class="side-fold-btn" id="sideFoldBtn" title="${label}" aria-label="${label}">${folded ? '⟩' : '⟨'}</button>
  </div>`;
}

/** 折叠按钮事件：切换 collapsed 类 + 持久化；移动端抽屉不受影响（按钮 CSS 隐藏） */
function mountSideFold() {
  const btn = document.getElementById('sideFoldBtn');
  const sb = document.getElementById('mainSidebar');
  if (!btn || !sb) return;
  btn.onclick = () => {
    const fold = !sb.classList.contains('collapsed');
    sb.classList.toggle('collapsed', fold);
    try { localStorage.setItem('ap_sidebar_folded', fold ? '1' : '0'); } catch { }
    btn.textContent = fold ? '⟩' : '⟨';
    const label = t(fold ? '展开侧边栏' : '收起侧边栏');
    btn.title = label; btn.setAttribute('aria-label', label);
  };
}

/* ---------------- A·桌面端窗口形态（2026-12-08 对齐 TeleAgent 桌面客户端） ----------------
 * PWA window-controls-overlay：安装为桌面应用后系统窗口按钮浮于应用右上，
 * 壳层用 env(titlebar-area-*) 预留标题条（CSS 侧）；本元素提供左上角 App 名。 */
function mountWcoTitle() {
  if (document.getElementById('wcoTitle')) return;
  const el = document.createElement('div');
  el.id = 'wcoTitle';
  el.className = 'wco-title';
  el.textContent = t('MetaForge');
  document.body.appendChild(el);
}

function layoutShell(kind, currentPath, title, contentHTML) {
  // P5.23 企业嵌入模式：URL 带 ?embed=1 时只出内容区（隐藏侧栏/顶栏），供 IM/iframe/门户嵌入
  if (isEmbedMode()) {
    return `<div class="layout embed-mode"><div class="main"><div class="content" id="pageContent" style="padding:0">${contentHTML}</div></div></div>`;
  }
  const user = getUser() || {};
  const isAdmin = user.role === 'admin';
  const folded = isSidebarFolded(); // B·侧边栏收起：折叠态进初始 HTML 防闪帧
  if (kind === 'chat') {
    // 对话页：极简顶栏 + 全高内容；移动端加悬浮按钮唤出会话抽屉
    return `
    <div class="layout">
      <div class="sidebar-mask" id="sidebarMask"></div>
      <aside class="sidebar ${folded ? 'collapsed' : ''}" id="mainSidebar">
        ${sideHeadHTML(folded)}
        <nav class="nav-group">${renderNav(frontNav, currentPath)}</nav>
        <div class="foot">
          <div style="display:flex;gap:6px;padding:0 4px 8px">${prefToggleHTML()}</div>
          <a class="nav-item" id="bellChat" href="javascript:;" title="${t('通知')}"><i class="ic">🔔</i><span class="nav-txt">${t('通知')}</span><span id="bellChatDot" style="display:none;color:#ef4444"> ●</span></a>
          <a class="nav-item" id="feedbackChat" href="javascript:;" title="${t('意见反馈')}"><i class="ic">💬</i><span class="nav-txt">${t('意见反馈')}</span></a>
          <a class="nav-item" id="pwdChat" href="javascript:;" title="${t('修改密码')}"><i class="ic">🔑</i><span class="nav-txt">${t('修改密码')}</span></a>
          ${isAdmin ? `<a class="nav-item" href="#/admin/dashboard" title="${t('进入后台')}"><i class="ic">⚙️</i><span class="nav-txt">${t('进入后台')}</span></a>` : ''}
          <a class="icp-link" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener">蜀ICP备2026078072号-1</a>
        </div>
      </aside>
      <button class="mobile-menu-btn" id="chatSessBtn" title="${t('历史会话')}" aria-label="${t('打开历史会话列表')}" style="position:fixed;top:58px;left:12px;z-index:45">☰</button>
      <div class="main">${contentHTML}</div>
    </div>`;
  }
  const navs = kind === 'admin' ? adminNav : frontNav;
  return `
  <div class="layout">
    <div class="sidebar-mask" id="sidebarMask"></div>
    <aside class="sidebar ${folded ? 'collapsed' : ''}" id="mainSidebar">
      ${sideHeadHTML(folded)}
      <nav class="nav-group">
        <div class="nav-title">${kind === 'admin' ? t('管理后台') : t('工作台')}</div>
        ${renderNav(navs, currentPath)}
      </nav>
      <div class="foot">
        <a class="nav-item" id="bellSide" href="javascript:;" title="${t('通知')}"><i class="ic">🔔</i><span class="nav-txt">${t('通知')}</span><span id="bellSideDot" style="display:none;color:#ef4444"> ●</span></a>
        ${kind === 'admin' ? `<a class="nav-item" href="#/home" title="${t('返回前台')}"><i class="ic">↩️</i><span class="nav-txt">${t('返回前台')}</span></a>` : `<a class="nav-item" id="feedbackSide" href="javascript:;" title="${t('意见反馈')}"><i class="ic">💬</i><span class="nav-txt">${t('意见反馈')}</span></a>${isAdmin ? `<a class="nav-item" href="#/admin/dashboard" title="${t('进入后台')}"><i class="ic">⚙️</i><span class="nav-txt">${t('进入后台')}</span></a>` : ''}`}
        <a class="icp-link" href="https://beian.miit.gov.cn/" target="_blank" rel="noopener">蜀ICP备2026078072号-1</a>
      </div>
    </aside>
    <div class="main">
      <div class="topbar">
        <div class="crumb"><button class="mobile-menu-btn" id="menuBtn" title="菜单" aria-label="打开导航菜单">☰</button> <span class="crumb-root">${t('MetaForge')} <span>/</span> </span><b>${esc(t(title))}</b></div>
        <div class="right">
          ${prefToggleHTML()}
          <div class="space-selector" id="spaceSelector">
            <select class="input" id="spaceSelect" style="width:160px;font-size:12px">
              <option value="">${t('全部空间')}</option>
            </select>
          </div>
          <span class="secure-badge" id="secureBadge" title="${t('平台安全防护：输入注入检测 · PII 脱敏 · 高危工具确认 · 产物核实')}">🛡 ${t('安全防护中')}</span>
          <span class="user-chip" id="userChip">
            <span class="avatar">${esc((user.nickname || user.username || 'U')[0])}</span>
            <span>${esc(user.nickname || user.username || '')}</span>
            ${isAdmin ? `<span class="role-tag">${t('管理员')}</span>` : ''}
          </span>
          <button class="btn sm" id="pwdBtn" title="修改密码">🔑</button>
          <button class="btn sm" id="logoutBtn">${t('退出')}</button>
        </div>
      </div>
      <div class="content" id="pageContent">${contentHTML}</div>
    </div>
  </div>`;
}

/* ---------------- P5.23 企业嵌入 / 网络环境 / 无障碍全局挂载 ---------------- */
/** 嵌入模式：URL 带 ?embed=1（或 hash 后带 ?embed=1）——隐藏侧栏/顶栏，只出内容。
 *  供 IM 客户端、门户 iframe、企业内网单页嵌入；登录态仍走本页 token（宿主需能传递）。 */
export function isEmbedMode() {
  try { return /[?&]embed=1/.test(location.href) || sessionStorage.getItem('ap_embed') === '1'; } catch { return false; }
}
/** 嵌入模式高度上报：iframe 自适应高度场景，宿主监听 message 拿 body 高度后自己调 iframe */
function postEmbedHeight() {
  const send = () => {
    try {
      const h = Math.max(document.body.scrollHeight, document.body.offsetHeight);
      if (window.parent !== window) window.parent.postMessage({ type: 'ap-embed-height', height: h }, '*');
    } catch { }
  };
  send();
  setTimeout(send, 600); // 异步渲染后再报一次（骨架屏→真实内容高度变化）
}
/** 离线提示条：断网时顶部常驻，恢复联网自动消失（弱网/离线场景的最低限度反馈） */
function mountOfflineBar() {
  if (document.getElementById('offlineBar')) return;
  const bar = document.createElement('div');
  bar.id = 'offlineBar';
  bar.className = 'offline-bar';
  bar.textContent = t('⚠️ 网络已断开——当前展示离线缓存内容，操作将无法保存');
  document.body.appendChild(bar);
  const sync = () => bar.classList.toggle('show', !navigator.onLine);
  sync();
  window.addEventListener('online', sync);
  window.addEventListener('offline', sync);
}
// 全局一次性初始化（与路由解耦：嵌入/离线/无障碍均不应被页面切换冲掉）
(function globalInits() {
  if (isEmbedMode()) {
    try { sessionStorage.setItem('ap_embed', '1'); } catch { } // hash 路由切页后仍保持嵌入
    const sk = document.querySelector('.skip-link'); if (sk) sk.remove();  // 嵌入态不需要跳转链接
    document.documentElement.classList.add('embed');
  } else {
    mountWcoTitle(); // A·桌面端窗口形态：WCO 标题条（仅安装后的桌面应用显示，CSS 控制）
  }
  mountOfflineBar();
})();

async function route() {  const hash = location.hash || '#/home';
  const path = hash.slice(1).split('?')[0];
  const segs = path.split('/').filter(Boolean);
  const base = '/' + segs.slice(0, segs[0] === 'admin' ? 2 : 1).join('/');
  const conf = routes[base];

  // UX-02（2026-12-03）：未注册路由不再静默回首页——给明确的 404 反馈 + 自动归还。
  // 覆盖场景：手输错链接、已下线功能的旧书签/旧深链（如 #/creation、#/admin/eval——2026-12-03 瘦身下线）。
  if (!conf) {
    if (currentDestroy) { try { currentDestroy(); } catch { } currentDestroy = null; }
    const app = document.getElementById('app');
    app.innerHTML = `<div class="layout-front" style="min-height:100vh;display:flex;align-items:center;justify-content:center">
      <div class="card" style="max-width:420px;padding:36px;text-align:center">
        <div style="font-size:44px">🧭</div>
        <h2 style="margin:12px 0 6px">${t('页面不存在')}</h2>
        <div style="color:var(--text-3);font-size:13.5px">${t('要找的页面不存在或已下线，3 秒后返回首页…')}</div>
        <div style="margin-top:16px"><a class="btn primary" href="#/home">${t('立即返回')}</a></div>
      </div>
    </div>`;
    clearTimeout(window.__nf404Timer);
    window.__nf404Timer = setTimeout(() => { location.hash = '#/home'; }, 3000);
    return;
  }

  // P3-2 融合（2026-11-06）：路由重定向（旧链接/书签兼容——如 #/skills → #/skills-market）
  if (conf.redirect) { location.hash = '#' + conf.redirect; return; }

  // 切页前清理上一页 destroy（防轮询/监听器泄漏）
  if (currentDestroy) { try { currentDestroy(); } catch (e) { console.warn('destroy err', e); } currentDestroy = null; }

  // P2-3（2026-11-09 HttpOnly Cookie 改造）：登录态改用 user 存在性判定——token 已 Cookie 化，
  // getToken 仅内存态（刷新即空）不能再作"已登录"依据；Cookie 过期时 api() 收到 401 会自动 logout 跳登录
  if (!getUser() && !conf.public && base !== '/login') { location.hash = '#/login'; return; }
  if (base === '/login' && getUser()) { location.hash = '#/home'; return; }
  if (conf.admin && getUser()?.role !== 'admin') { toast(t('需要管理员权限'), 'err'); location.hash = '#/home'; return; }

  const params = segs.slice(conf.layout === 'chat' ? 1 : (base.split('/').length - 1));

  const app = document.getElementById('app');
  if (conf.layout === 'none') {
    app.innerHTML = '';
    const mod = await conf.page();
    const ret = await mod.render(app, params);
    if (typeof ret?.destroy === 'function') currentDestroy = ret.destroy;
  } else {
    app.innerHTML = layoutShell(conf.layout, path, conf.title, skeletonHTML(conf.layout));
    // P5.23 嵌入模式：隐藏 chrome 后还需把高度报给宿主（iframe 自适应高度场景）
    if (isEmbedMode()) postEmbedHeight();
    const lb = document.getElementById('logoutBtn');
    if (lb) lb.onclick = async () => {
      if (await confirmBox(t('确定退出登录？'))) {
        // P2-3 连带修复（2026-11-09）：必须先调后端 /auth/logout（吊销当前 token + 清 HttpOnly Cookie）
        // 再清本地态——否则 Cookie 在"退出"后仍有效至 TTL（7 天），共享电脑上属假登出；
        // 此前该端点从未被前端接线（孤儿接口），Node 级测试只验了端点本身没验 UI 集成。
        // 网络失败不阻断本地登出（避免用户被困），失败时 Cookie 靠 TTL 自然过期兜底。
        try { await api('/auth/logout', { method: 'POST' }); } catch { }
        logout(); location.hash = '#/login';
      }
    };
    const uc = document.getElementById('userChip');
    if (uc) uc.onclick = () => location.hash = '#/home';
    // 通知铃铛（侧栏入口，front/admin/chat 三种布局统一挂载）：未读红点 + 通知面板
    mountBell();
    // 意见反馈（全站固定入口，front/admin/chat 三种布局统一挂载）
    mountFeedback();
    // 修改密码（顶栏 🔑 / 对话页侧栏入口，全员可用）：原密码验证 + 弱口令拦截由后端保障
    mountPwdChange();
    // 主题/语言切换（P3）：顶栏与对话页侧栏按钮绑定
    mountPrefToggles();
    mountPwdToggles(); // 2026-12-18：密码显示/隐藏切换自动挂载
    const box = document.getElementById('pageContent') || app.querySelector('.main');
    const mod = await conf.page();
    try {
      const ret = await mod.render(box, params);
      if (typeof ret?.destroy === 'function') currentDestroy = ret.destroy;
    } catch (e) {
      console.error(e);
      box.innerHTML = `<div class="empty-box"><div class="big">⚠️</div>${t('页面加载失败：')}${esc(e.message)}</div>`;
    }
    // 移动端汉堡菜单：页面渲染后挂载（chat 布局的 .chat-side 此时才存在）
    mountMobileMenu();
    // B·侧边栏收起：桌面端折叠按钮（每次壳层重渲后重挂，onclick 覆盖式绑定无泄漏）
    mountSideFold();
    if (!location.hash.startsWith('#/login') && !location.hash.startsWith('#/chat')) {
      mountSpaceSelector();
    }
  }
}

  // 空间选择器（V2.4 #9 2026-10-31）：加载空间列表 + 设置全局 currentSpace + 绑定刷新
let spaceSelectorMounted = false;
window.__currentSpace = window.__currentSpace || ''; // 初始化全局变量
async function mountSpaceSelector() {
  if (spaceSelectorMounted) return;
  const sel = document.getElementById('spaceSelect');
  if (!sel) return;
  spaceSelectorMounted = true;
  try {
    const j = await api('/agents/spaces/list');
    const spaces = j.data || [];
    spaces.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      sel.appendChild(opt);
    });
  } catch { /* 静默 */ }
  // 恢复上次选择的空间
  if (window.__currentSpace) sel.value = window.__currentSpace;
  sel.onchange = () => {
    window.__currentSpace = parseInt(sel.value) || '';
    route(); // 重新加载当前页面
  };
}

/** 骨架屏（体验优化）：路由切换 shimmer 占位，替代白屏/⏳ 文案 */
function skeletonHTML(kind) {
  if (kind === 'chat') {
    return `<div class="skel-page">
      <div class="skel skel-title" style="margin:18px auto 22px"></div>
      <div class="skel skel-card" style="width:70%;margin:0 auto 26px;height:120px"></div>
      <div class="skel skel-line" style="width:55%"></div>
      <div class="skel skel-line" style="width:75%"></div>
      <div class="skel skel-line" style="width:40%"></div>
    </div>`;
  }
  return `<div class="skel-page">
    <div class="skel skel-title"></div>
    <div class="skel skel-card" style="height:52px;margin-bottom:14px"></div>
    <div class="grid-4" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;margin-bottom:14px">
      ${'<div class="skel skel-card" style="height:84px"></div>'.repeat(4)}
    </div>
    <div class="skel skel-line" style="width:60%"></div>
    <div class="skel skel-line" style="width:85%"></div>
    <div class="skel skel-line" style="width:70%"></div>
    <div class="skel skel-line" style="width:45%"></div>
  </div>`;
}

/** 移动端汉堡菜单：侧栏/会话栏抽屉 + 遮罩（≤768px 生效，桌面端按钮 display:none）
 *  chat 布局的 .chat-side 在页面模块 async 渲染后才存在——绑定延迟重试 */
function mountMobileMenu(tries = 0) {
  const btn = document.getElementById('menuBtn') || document.getElementById('chatSessBtn');
  const sidebar = document.getElementById('mainSidebar');
  const chatSide = document.querySelector('.chat-side');
  const mask = document.getElementById('sidebarMask');
  if (!btn || !mask) return;
  if (btn.dataset.mounted === '1') return;
  // 对话页：按钮唤出会话抽屉（chat-side）；其余页：唤出主导航抽屉
  const target = btn.id === 'chatSessBtn' ? chatSide : sidebar;
  if (!target) {
    if (tries < 10) setTimeout(() => mountMobileMenu(tries + 1), 200); // 等页面模块渲染出 .chat-side
    return;
  }
  btn.dataset.mounted = '1';
  const close = () => { target.classList.remove('open'); mask.classList.remove('show'); };
  btn.onclick = () => {
    target.classList.toggle('open');
    mask.classList.toggle('show', target.classList.contains('open'));
  };
  mask.onclick = close;
  // 点击导航/会话项后自动收起抽屉
  target.querySelectorAll('.nav-item, .sess-item').forEach(a => a.addEventListener('click', close));
}

/** 通知铃铛（通知中心）：侧栏「🔔 通知」入口 + 未读红点 + 弹出通知面板 */
async function mountBell() {
  const bell = document.getElementById('bellSide') || document.getElementById('bellChat');
  if (!bell) return;
  let unread = 0;
  try {
    const j = await api('/notify');
    unread = j.data?.unread || 0;
  } catch { /* 静默：通知接口异常不阻塞页面 */ }
  const dot = document.getElementById('bellSideDot') || document.getElementById('bellChatDot');
  if (dot) dot.style.display = unread ? '' : 'none';
  if (bell.dataset.mounted === '1') return;
  bell.dataset.mounted = '1';
  bell.onclick = async () => openNotifyPanel(dot);
}

async function openNotifyPanel(dot) {
  let data;
  try { data = (await api('/notify')).data; } catch { return toast('通知加载失败', 'err'); }
  const list = data.list || [];
  const m = modal({
    title: `🔔 ${t('通知中心')}${data.unread ? `（${data.unread} ${t('条未读')}）` : ''}`,
    body: `
      <div id="notifyList">
        ${list.length ? list.map(n => `
          <div class="notify-item" data-id="${n.id}" data-link="${esc(n.link || '')}" style="display:flex;gap:10px;padding:10px 12px;border-bottom:1px solid var(--surface-2,#f1f3f7);cursor:${n.link ? 'pointer' : 'default'};opacity:${n.is_read ? 0.65 : 1}">
            <span style="font-size:18px">${n.type === 'agent_publish' ? '🤖' : n.type === 'quota' ? '📊' : n.type === 'feedback' ? '💬' : '📢'}</span>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:600;color:var(--text)">${esc(n.title)}${n.is_read ? '' : ' <span style="color:#ef4444;font-size:11px">NEW</span>'}</div>
              <div style="font-size:12px;color:var(--text-3);margin-top:2px">${esc(n.content)}</div>
              <div style="font-size:11px;color:#c0c4cc;margin-top:4px">${esc((n.created_at || '').slice(0, 16))}</div>
            </div>
          </div>`).join('') : `<div style="padding:30px;text-align:center;color:var(--text-3)">${t('暂无通知')}</div>`}
      </div>
      <style>.notify-item:hover{background:var(--surface-2,#f8faff)}</style>`,
    foot: `<button class="btn" data-readall>${t('全部已读')}</button><button class="btn primary" data-close>${t('关闭')}</button>`,
    onMount(mask, close) {
      mask.querySelector('[data-close]').onclick = close;
      mask.querySelector('[data-readall]').onclick = async () => {
        await api('/notify/read-all', { method: 'POST' });
        close(); toast(t('已全部标记为已读'));
        if (dot) dot.style.display = 'none';
      };
      mask.querySelectorAll('.notify-item').forEach(item => {
        item.onclick = async () => {
          await api(`/notify/${item.dataset.id}/read`, { method: 'POST' }).catch(() => { });
          close();
          const link = item.dataset.link;
          if (link && link.startsWith('#')) location.hash = link.slice(1);
        };
      });
    },
  });
}

/** 意见反馈（全站固定入口）：弹窗收集 问题类型+描述+联系方式，提交落库；
 *  下方同屏展示「我的反馈」处理状态与回复（闭环可见） */
function mountFeedback() {
  const btn = document.getElementById('feedbackSide') || document.getElementById('feedbackChat');
  if (!btn || btn.dataset.mounted === '1') return;
  btn.dataset.mounted = '1';
  btn.onclick = openFeedbackModal;
}

async function openFeedbackModal() {
  let mine = [];
  try { mine = (await api('/feedback/mine')).data; } catch { }
  const TYPE_META = { bug: { ic: '🐛', label: t('Bug 报告') }, suggest: { ic: '💡', label: t('功能建议') }, consult: { ic: '❓', label: t('使用咨询') } };
  const m = modal({
    title: '💬 ' + t('意见反馈'),
    wide: true,
    body: `
      <style>
        .fb-types{display:flex;gap:8px;margin-bottom:12px}
        .fb-type{flex:1;padding:10px 8px;border:1px solid #e5e7eb;border-radius:10px;cursor:pointer;text-align:center;font-size:12px;color:var(--text-2);transition:.12s}
        .fb-type:hover{border-color:#93c5fd}
        .fb-type.on{border-color:#2452e4;background:#f0f6ff;color:#2452e4;font-weight:600}
        .fb-mine{margin-top:18px;border-top:1px dashed var(--border,#e5e7eb);padding-top:14px}
        .fb-item{padding:10px 12px;border:1px solid var(--surface-2,#f1f3f7);border-radius:10px;margin-bottom:8px;font-size:12px}
      </style>
      <div class="fb-types" id="fbTypes">
        ${Object.entries(TYPE_META).map(([k, v]) => `<div class="fb-type ${k === 'suggest' ? 'on' : ''}" data-t="${k}">${v.ic}<br>${v.label}</div>`).join('')}
      </div>
      <textarea id="fbContent" rows="4" class="input" style="width:100%;box-sizing:border-box;resize:vertical" placeholder="${t('请详细描述你遇到的问题或建议…')}"></textarea>
      <input id="fbContact" class="input" style="width:100%;box-sizing:border-box;margin-top:8px" placeholder="${t('联系方式（可选，便于我们回访）')}">
      ${mine.length ? `
      <div class="fb-mine">
        <div style="font-size:12px;color:var(--text-3);margin-bottom:8px">${t('📋 我的历史反馈（处理后这里会显示回复）')}</div>
        ${mine.slice(0, 5).map(f => `
          <div class="fb-item">
            <div style="display:flex;justify-content:space-between;gap:8px">
              <span>${TYPE_META[f.type]?.ic || '💬'} ${esc((f.content || '').slice(0, 60))}${(f.content || '').length > 60 ? '…' : ''}</span>
              <span class="tag ${f.status === 'processed' ? 'green' : 'orange'}" style="font-size:10px;flex-shrink:0">${f.status === 'processed' ? t('已处理') : t('待处理')}</span>
            </div>
            ${f.status === 'processed' && f.reply ? `<div style="margin-top:6px;padding:8px 10px;background:var(--surface-2,#f0fdf4);border-radius:8px;color:var(--success,#166534)">↩ ${t('管理员回复')}：${esc(f.reply)}</div>` : ''}
            <div style="color:#c0c4cc;margin-top:4px">${esc((f.created_at || '').slice(0, 16))}</div>
          </div>`).join('')}
      </div>` : ''}`,
    foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-submit>${t('提交反馈')}</button>`,
    onMount(mask, close) {
      let type = 'suggest';
      mask.querySelectorAll('.fb-type').forEach(t => t.onclick = () => {
        type = t.dataset.t;
        mask.querySelectorAll('.fb-type').forEach(x => x.classList.toggle('on', x === t));
      });
      mask.querySelector('[data-cancel]').onclick = close;
      mask.querySelector('[data-submit]').onclick = async () => {
        const content = mask.querySelector('#fbContent').value.trim();
        if (!content) return toast(t('请填写反馈内容'), 'err');
        const btn2 = mask.querySelector('[data-submit]');
        btn2.disabled = true; btn2.textContent = t('提交中…');
        try {
          const j = await api('/feedback', { method: 'POST', body: { type, content, contact: mask.querySelector('#fbContact').value.trim() } });
          toast(j.msg || t('反馈已提交'));
          close();
        } catch (e) { toast(e.message, 'err'); btn2.disabled = false; btn2.textContent = t('提交反馈'); }
      };
    },
  });
}

// 供对话页悬浮帮助按钮等外部入口唤起（app.js 模块作用域外不可见）
window.__openFeedback = openFeedbackModal;

/** 修改密码弹窗（自服务入口，走 /auth/login/change-password：原密码验证 + 弱口令拦截 + 清除强制改密标记） */
function mountPwdChange() {
  const btn = document.getElementById('pwdBtn') || document.getElementById('pwdChat');
  if (!btn || btn.dataset.mounted === '1') return;
  btn.dataset.mounted = '1';
  btn.onclick = () => {
    const m = modal({
      title: t('🔑 修改密码'),
      body: `
        <div class="u-pwd-form">
          <label>${t('原密码')}</label><input class="input" id="oldPwd" type="password" autocomplete="current-password" placeholder="${t('输入当前密码')}">
          <label>${t('新密码（至少 6 位，不能是常见默认口令）')}</label><input class="input" id="newPwd" type="password" autocomplete="new-password" placeholder="${t('输入新密码')}">
          <label>${t('确认新密码')}</label><input class="input" id="newPwd2" type="password" autocomplete="new-password" placeholder="${t('再次输入新密码')}">
        </div>
        <style>.u-pwd-form label{display:block;font-size:12px;color:var(--text-3);margin:12px 0 4px}</style>`,
      foot: `<button class="btn" data-cancel>${t('取消')}</button><button class="btn primary" data-save>${t('确认修改')}</button>`,
      onMount(mask, close) {
        mountPwdToggles(mask); // 2026-12-18：密码显示/隐藏切换
        mask.querySelector('[data-cancel]').onclick = close;
        mask.querySelector('[data-save]').onclick = async () => {
          const oldPwd = mask.querySelector('#oldPwd').value;
          const p1 = mask.querySelector('#newPwd').value;
          const p2 = mask.querySelector('#newPwd2').value;
          if (!oldPwd) return toast(t('请输入原密码'), 'err');
          if (p1.length < 6) return toast(t('新密码至少 6 位'), 'err');
          if (p1 !== p2) return toast(t('两次输入的新密码不一致'), 'err');
          try {
            // P2-3 连带修复（2026-11-09）：①路径修正 /auth/login/change-password（原 /auth/change-password 恒 404，
            // 与登录页 forceChangePwd 同款存量死链）；②后端改密即吊销旧 token 并重签 fresh token——必须同步
            // setLogin 更新内存凭据，否则下一次请求携带已吊销的旧 Bearer 头压过新 Cookie，直接 401 被踢回登录页
            const j = await api('/auth/login/change-password', { method: 'POST', body: { oldPwd, newPwd: p1 } });
            if (j.data?.token) setLogin(j.data.token, getUser());
            toast(j.msg || t('已保存'));
            close();
          } catch (e) { toast(e.message, 'err'); }
        };
      },
    });
  };
}

// AR-3（2026-12-01）：CSP 收紧配套——data-hash 导航委托（替代内联 onclick，script-src 不再依赖 'unsafe-inline'）
document.addEventListener('click', (e) => {
  const el = e.target && e.target.closest ? e.target.closest('[data-hash]') : null;
  if (el) { e.preventDefault(); location.hash = el.getAttribute('data-hash'); }
});

window.addEventListener('hashchange', route);
route();
