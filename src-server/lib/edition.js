/** 版本分级 + License 授权控制（V2.2 #8 2026-10-31；V3 商业化授权 2026-12-03）
 *  两套商业化体系正交并存，勿混：
 *  - License（本模块）：私有化部署的版本分级与授权模式（community/professional/enterprise），
 *    决定「这套部署有什么功能、授权到什么时候」；
 *  - users.plan（lib/plans.js）：SaaS 包周期套餐配额，决定「这个用户有多少配额」。
 *
 *  【V3 商业授权模式】license_type 字段区分三种售卖形态：
 *  - perpetual（私有化买断）：expires_at 不参与降级判定（永久有效），含 maintenance_until 维保期——
 *    维保到期不影响使用（功能永久可用），仅影响「升级新版本」资格（upgrade_allowed）；
 *  - subscription（包周期订阅，年付/月付）：到期后 14 天宽限（宽限内 edition 保持、标记 grace），
 *    宽限结束降级社区版；
 *  - trial（试用）：同 subscription 到期语义，另有 trial 标记（前端试用横幅）。
 *  历史 License（无 license_type 字段）按 subscription 处理——零行为变化（向后兼容铁律）。
 *
 *  设计原则「不锁死不裸奔」：License 缺失/损坏 JSON/验签失败/格式非法/过期/绑定不匹配 → 显式降级 community
 *  并 console.warn 原因，不抛错不阻塞启动（社区版基础功能全可用，专业/企业特性关闭）。
 *
 *  验签：Ed25519（Node 22 内置 crypto，零第三方依赖）。签发私钥只存在签发机
 *  （scripts/issue-license.js 自动生成/读取），绝不入库/仓库；本模块仅内置公钥。
 *  对 canonical 序列化串（固定五字段 + 可选字段存在才纳入，键按字母序）做 crypto.verify——
 *  历史 v1 License 无新字段，签名串不变、验签照常通过。
 *
 *  【多公钥 keyring（AR-4，2026-12-01）】内置公钥不再是单个常量而是带 kid 的表（BUILTIN_PUBLIC_KEYS）：
 *  轮换 = 新钥以新 kid 追加到表头、旧钥保留到其签发 License 全部到期后再删——多钥并存期内新旧 License
 *  同时有效，消除「换钥当天必然有一批 License 验签失败」的断档。License 的 kid 字段仅作选钥提示、
 *  不参与签名（历史无 kid 的 License 全表遍历验签，向后兼容）。
 *  私钥生命周期（生成/加密/备份/轮换/吊销/台账）见 docs/AR-4签发机私钥托管方案.md。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 【内置公钥表】Ed25519 公钥（32 字节 hex）+ kid（密钥标识，License 内同名选钥用）。
//  表序即尝试优先级；k2026-11 = 2026-11-09 第二次轮换的生产钥（第一轮 a95707e3… 的私钥随「代码管理」
//  目录误删彻底丢失、成孤儿公钥）。现私钥在签发机 ~/Desktop/APP/license-signing/（600 权限），
//  绝不入库/仓库/部署机——仓库内只允许出现公钥。
//  【轮换做法】签发机 node scripts/issue-license.js --kid <新kid> --private-key <新路径> ... →
//  新公钥 {kid, hex} 追加到本表**表头**并随版本发布 → 旧钥保留至其全部 License 到期（或吊销）后再删。
//  应急口：LICENSE_PUBKEYS（JSON 数组）> LICENSE_PUBKEY_HEX（单钥），均在启动时告警留痕。
const BUILTIN_PUBLIC_KEYS = [
  {
    kid: 'k2026-11',
    hex: 'b680ca655104ee21e51a278b7b222274a55c9e79252c5a8a0e6b4e178100ad30',
  },
];
// 【已知不安全公钥清单】（P3-9 告警比对基准，不再用于签发）：生效公钥命中任一项时启动告警——
//  ① 1578bab4…：原始开发/联调测试钥（已随历史源码公开，私钥可能在开发机出现过）；
//  ② a95707e3…：2026-11-09 第一次轮换的生产钥（私钥随签发目录误删，防有人从恢复工具找回私钥自签）
const LEGACY_PUBKEY_HEXES = [
  '1578bab46a80278b79e4f871e063ecaeb7b64cf16eb6596f88cf719b819fedb4',
  'a95707e3da62a263103e0c1ddf183894b3993d7650d88e98919ab638462b9d2f',
];

// License 参与签名的固定五字段（canonical 序列化按字母序：customer/edition/expires_at/issued_at/license_key）
const SIGNED_FIELDS = ['customer', 'edition', 'expires_at', 'issued_at', 'license_key'];
// V3 可选签名字段：License 中存在（非 null/undefined）才纳入 canonical——
// 历史 v1 License 无这些字段 → 签名串与五字段时代完全一致，验签零回归
const OPTIONAL_SIGNED_FIELDS = ['bind', 'license_type', 'limits', 'maintenance_until'];

// 商业授权模式（V3 2026-12-03）：perpetual 买断 / subscription 周期订阅 / trial 试用
// 缺省（历史 License 无该字段）按 subscription —— 保持「到期降级」旧语义
const LICENSE_TYPES = ['perpetual', 'subscription', 'trial'];
// 订阅到期宽限期（天）：到期后高级功能仍可用但打 grace 标记，宽限结束才降级
const GRACE_DAYS = 14;

// 版本决策表：features 为该版本可用特性集（高版本包含低版本全部特性—— License 决定部署级功能开关）
const EDITIONS = {
  community: {
    name: '社区版',
    features: ['agents', 'kb', 'workflow', 'mcp', 'openapi'],
  },
  professional: {
    name: '专业版',
    features: ['agents', 'kb', 'workflow', 'mcp', 'openapi', 'dingtalk', 'unlimited'],
  },
  enterprise: {
    name: '企业版',
    features: ['agents', 'kb', 'workflow', 'mcp', 'openapi', 'dingtalk', 'audit_flow', 'unlimited', 'priority_support'],
  },
};

// Ed25519 原始 32 字节公钥 → SPKI KeyObject（固定 12 字节 DER 前缀封装，node:crypto 标准姿势，零依赖）
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
function publicKeyFromHex(hex) {
  const raw = Buffer.from(String(hex || '').trim(), 'hex');
  if (raw.length !== 32) throw new Error('License 公钥长度非法（期望 32 字节 hex，实际 ' + raw.length + ' 字节）');
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

/** 生效公钥表：LICENSE_PUBKEYS（JSON 数组，多钥）> LICENSE_PUBKEY_HEX（单钥）> 内置 keyring。
 *  返回 { keys, source, error }——error 非空即公钥配置异常（调用方按 badpubkey fail-closed），
 *  与「验签失败」严格区分：换钥排障时先排配置错，再查 License 文件。
 *  两个覆盖口与 LICENSE_PUBKEY_HEX 同级风险（拿到 shell 者本可自签），故在 loadLicense 统一告警留痕。 */
function resolveKeyring() {
  const multi = String(process.env.LICENSE_PUBKEYS || '').trim();
  const single = String(process.env.LICENSE_PUBKEY_HEX || '').trim();
  let source = '内置公钥表';
  let raw = BUILTIN_PUBLIC_KEYS;
  if (multi) {
    source = '环境变量 LICENSE_PUBKEYS';
    try {
      const arr = JSON.parse(multi);
      if (!Array.isArray(arr) || !arr.length) return { keys: [], source, error: 'LICENSE_PUBKEYS 需为非空 JSON 数组' };
      raw = arr.map((k, i) => ({ kid: String((k && k.kid) || `env-${i + 1}`).trim(), hex: String((k && k.hex) || '').trim() }));
    } catch (e) {
      return { keys: [], source, error: 'LICENSE_PUBKEYS JSON 解析失败：' + e.message };
    }
  } else if (single) {
    source = '环境变量 LICENSE_PUBKEY_HEX';
    raw = [{ kid: 'env', hex: single }];
  }
  // 逐把校验 64 hex：单把非法只淘汰该把（多钥并存时另一把仍可救场）；全非法才算配置异常
  const keys = raw
    .filter((k) => /^[0-9a-fA-F]{64}$/.test(String(k.hex || '').trim()))
    .map((k) => ({ kid: k.kid || 'k?', hex: String(k.hex).trim().toLowerCase() }));
  if (!keys.length) return { keys: [], source, error: `${source} 中无合法公钥（需 64 个十六进制字符）` };
  return { keys, source, error: null };
}

/** 当前生效公钥表快照（验签自检/文档核对用；公钥本身可公开，不打码） */
function getPublicKeys() {
  return resolveKeyring().keys.map((k) => ({ ...k }));
}

/** 当前生效的首个公钥 hex（兼容旧调用：verify-license.js 缺省公钥、单钥展示场景） */
function getPublicKeyHex() {
  const { keys } = resolveKeyring();
  return keys.length ? keys[0].hex : String(process.env.LICENSE_PUBKEY_HEX || '').trim();
}

/** 验签：有 kid 时只认该 kid 对应公钥（kid 打错即 fail-closed，不跨钥兜底——否则诊断被静默吞掉）；
 *  无 kid 时遍历全表（历史 License 向后兼容）。kid 不参与签名：篡改 kid 只会选不到钥或验签失败，
 *  无法借此提升权限，故无需纳入 canonical（纳入会破坏所有历史 License 的签名串）。
 *  opts.ignoreKid：调用方已用单一公钥锁定信任源（如 verify-license.js --pubkey），此时 kid 仅作展示，
 *  不再参与选钥——否则「显式指定新钥 + 新 License 带新 kid」的轮换自检会被误判 badkid。 */
function verifySignature(keys, lic, opts = {}) {
  const canonical = canonicalOf(lic);
  const okWith = (hex) => {
    if (typeof lic.signature !== 'string' || !lic.signature) return false;
    try {
      return crypto.verify(null, Buffer.from(canonical, 'utf8'), publicKeyFromHex(hex), Buffer.from(lic.signature, 'hex'));
    } catch { return false; } // 签名非 hex 等异常按验签失败处理（fail-closed）
  };
  const kid = !opts.ignoreKid && typeof lic.kid === 'string' ? lic.kid.trim() : '';
  if (kid) {
    const hit = keys.find((k) => k.kid === kid);
    if (!hit) return 'badkid';
    return okWith(hit.hex) ? 'ok' : 'badsig';
  }
  return keys.some((k) => okWith(k.hex)) ? 'ok' : 'badsig';
}

/** dataDir 与 db.js 同款环境变量逻辑（db.js 位于 src-server/、本模块位于 src-server/lib/，故相对路径多退一层） */
function resolveDataDir() {
  return process.env.AGENT_DATA_DIR || path.join(__dirname, '..', '..', 'data');
}

/** canonical 序列化：固定五字段 + 可选字段存在才纳入，键按字母序（签发/验证两端共用，防实现漂移）。
 *  V3：递归排序对象键（stable stringify）——limits 等嵌套对象不依赖签发端 JSON 键序，
 *  避免「签发端键序不同 → canonical 不同 → 有效 License 验签失败」的隐蔽缺陷。 */
function canonicalOf(lic) {
  const fields = [...SIGNED_FIELDS];
  for (const k of OPTIONAL_SIGNED_FIELDS) {
    if (lic && lic[k] !== undefined && lic[k] !== null) fields.push(k);
  }
  const stable = (v) => {
    if (Array.isArray(v)) return v.map(stable);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = stable(v[k]);
      return o;
    }
    return v;
  };
  const o = {};
  for (const k of fields.sort()) o[k] = lic ? stable(lic[k]) : undefined;
  return JSON.stringify(o);
}

/** 本机指纹（绑定校验用）：hostname + 对外域名。
 *  域名来源优先级：AGENT_PUBLIC_DOMAIN 环境变量 > data/fingerprint.json 的 domain 字段
 *  （后台 License 管理页可配置，避免私有化客户改环境变量要重启容器）。
 *  域名未配置时 domain 绑定项跳过校验并告警——fail-open 哲学：不能因「忘了配域名」锁死客户。 */
function machineFingerprint() {
  const os = require('os');
  const host = String(os.hostname() || '').trim().toLowerCase();
  let domain = String(process.env.AGENT_PUBLIC_DOMAIN || '').trim().toLowerCase();
  if (!domain) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(resolveDataDir(), 'fingerprint.json'), 'utf8'));
      domain = String(j.domain || '').trim().toLowerCase();
    } catch { /* 无指纹配置文件：domain 留空 */ }
  }
  return { host, domain };
}

/** 绑定校验：bind 为 ['domain:customer.com', 'host:srv-01'] 形态（大小写不敏感）。
 *  - host:xxx 与 os.hostname() 精确匹配；
 *  - domain:xxx 与配置域名精确匹配或为其子域（www.customer.com 命中 customer.com）；
 *  - 未配置域名时 domain 项跳过（fail-open，warn 留痕）；
 *  - 命中任一项即通过；bind 为空/缺失视为未绑定（通过）。 */
function verifyBind(bind) {
  if (!Array.isArray(bind) || !bind.length) return { ok: true, matched: null, skipped: [] };
  const fp = machineFingerprint();
  const skipped = [];
  const domainItems = bind.filter((b) => String(b).toLowerCase().trim().startsWith('domain:')).length;
  for (const raw of bind) {
    const item = String(raw || '').trim().toLowerCase();
    if (!item || !item.includes(':')) continue;
    const idx = item.indexOf(':');
    const kind = item.slice(0, idx).trim();
    const val = item.slice(idx + 1).trim();
    if (!val) continue;
    if (kind === 'host' && fp.host === val) return { ok: true, matched: item, skipped };
    if (kind === 'domain') {
      if (!fp.domain) { skipped.push(item); continue; }
      if (fp.domain === val || fp.domain.endsWith('.' + val)) return { ok: true, matched: item, skipped };
    }
  }
  // 全部 domain 项因未配置域名而跳过 → 视为通过（不锁死），但由调用方告警
  if (domainItems > 0 && skipped.length === domainItems) return { ok: true, matched: null, skipped };
  return { ok: false, matched: null, skipped };
}

/** 本地日期 'YYYY-MM-DD'（到期比较用；不用 toISOString——UTC 偏移会跨日误判） */
function localDateStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---- 模块级缓存（License 文件更新/公钥环境变量变更后调 refreshLicense() 热加载，无 TTL 陈旧问题）----
let cache = null;

/** 降级原因 → 人话（warn 日志 / 启动横幅用） */
function reasonDescription(r) {
  return ({
    missing: '未找到 license.json',
    badjson: 'JSON 解析失败',
    badpubkey: '公钥配置异常（hex 非法，检查 LICENSE_PUBKEY_HEX 或内置公钥）',
    badsig: '验签失败（内容被篡改或公钥不匹配）',
    badformat: 'License 字段格式非法',
    badedition: 'edition 档位非法',
    badkid: 'License 指定的密钥标识（kid）不在本机公钥表中（License 由更新版本签发，需升级平台或补公钥）',
    expired: '已过期',
    badbind: '部署绑定不匹配（License 绑定的域名/主机名与本机不一致，可能被复制到其他服务器）',
  })[r] || r;
}

/** 公钥来源与不安全钥的启动告警（F1/P3-9 口径：留审计痕迹 + 心理威慑；只告警不阻塞启动） */
function warnKeyringSource(keyring) {
  if (process.env.LICENSE_PUBKEYS || process.env.LICENSE_PUBKEY_HEX) {
    console.warn(`[edition] 公钥经环境变量覆盖（${keyring.source}）——请确认这是签发机轮换操作，生产部署机不应设置该变量`);
  }
  const leaked = keyring.keys.filter((k) => LEGACY_PUBKEY_HEXES.includes(k.hex));
  if (leaked.length) {
    console.warn(`[edition] 生效公钥表命中已知不安全公钥清单（${leaked.map((k) => k.kid).join('、')}）——请按 docs/AR-4签发机私钥托管方案.md 轮换并从表内移除`);
  }
  if (keyring.error) console.warn(`[edition] 公钥配置异常：${keyring.error}`);
}

/** 升级资格（V3）：perpetual 买断看维保期——当前版本发布日 <= maintenance_until 才允许升级新版本；
 *  订阅/试用在有效期内总是可升级；社区版（无 License）不受限（本来就免费）。
 *  RELEASE_DATE 从 version.js 懒加载（无副作用模块），缺失时容错为不限制（fail-open）。 */
function upgradeAllowedFor(lic) {
  if (!lic) return true;
  const type = lic.license_type || 'subscription';
  if (type !== 'perpetual') return true;
  if (!lic.maintenance_until) return true;
  try {
    const { RELEASE_DATE } = require('./version');
    return String(lic.maintenance_until) >= String(RELEASE_DATE || '1970-01-01');
  } catch { return true; }
}

/** 读 + 验签 + 判到期/绑定（V3：买断永久 / 订阅宽限 14 天）：任何失败显式降级 community（不抛错——启动链路绝不因 License 卡死） */
function loadLicense() {
  const file = path.join(resolveDataDir(), 'license.json');
  const keyring = resolveKeyring();
  warnKeyringSource(keyring);
  let lic = null;
  let reason = 'ok';
  let grace = false;
  let graceEnd = null;
  let bindInfo = { ok: true, matched: null, skipped: [] };
  // V2.2 审查加固（Y1）：公钥配置异常独立分类 badpubkey——原实现把构建公钥的异常吞进验签分支误报 badsig，
  //  管理员换公钥打错字会被误导去排查 License 文件
  if (keyring.error) reason = 'badpubkey';
  try {
    if (!fs.existsSync(file)) {
      reason = 'missing';
    } else if (keyring.error) {
      lic = null; // 公钥表非法：不读文件不验签（fail-closed 降级），reason 保持 'badpubkey'
    } else {
      lic = JSON.parse(fs.readFileSync(file, 'utf8'));
      const verdict = verifySignature(keyring.keys, lic); // 按 kid 选钥；无 kid 遍历全表（向后兼容）
      if (verdict !== 'ok') { reason = verdict; lic = null; }
      else if (!EDITIONS[lic.edition]) { reason = 'badedition'; lic = null; }
      else if (typeof lic.customer !== 'string' || !lic.customer.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(String(lic.expires_at || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(lic.issued_at || ''))) {
        reason = 'badformat'; lic = null; // 签名有效但字段形态非法（防御：签发端 bug / 手工改字段后重签）
      }
      // V3 新字段形态校验（存在才校验，历史 License 零影响）
      else if (lic.license_type != null && !LICENSE_TYPES.includes(String(lic.license_type))) { reason = 'badformat'; lic = null; }
      else if (lic.maintenance_until != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(lic.maintenance_until))) { reason = 'badformat'; lic = null; }
      else if (lic.bind != null && (!Array.isArray(lic.bind) || lic.bind.some((x) => typeof x !== 'string'))) { reason = 'badformat'; lic = null; }
      // 部署绑定校验：不匹配 = 疑似复制到其他服务器 → 降级
      else if (!(bindInfo = verifyBind(lic.bind)).ok) { reason = 'badbind'; lic = null; }
      else {
        const type = lic.license_type ? String(lic.license_type) : 'subscription';
        if (type !== 'perpetual' && String(lic.expires_at) < localDateStr()) {
          // 订阅/试用到期：到期日当天仍有效（< 今天算过期）；先看是否在 14 天宽限期内
          graceEnd = localDateStr(new Date(Date.parse(String(lic.expires_at) + 'T00:00:00Z') + GRACE_DAYS * 86400000));
          if (localDateStr() <= graceEnd) {
            grace = true; // 宽限内：edition 保持，打 grace 标记（前端提示续费）
          } else {
            reason = 'expired'; lic = null;
          }
        }
      }
      if (bindInfo && bindInfo.skipped && bindInfo.skipped.length && lic) {
        console.warn(`[edition] 绑定校验：本机未配置对外域名，跳过域名绑定项（${bindInfo.skipped.join('、')}）——请在后台 License 页或 AGENT_PUBLIC_DOMAIN 配置`);
      }
    }
  } catch { if (reason !== 'badpubkey') reason = 'badjson'; lic = null; }

  const edition = lic ? lic.edition : 'community';
  if (reason !== 'ok') {
    // 降级不抛错：console.warn 原因，社区版基础功能照常（「不锁死不裸奔」）
    console.warn(`[edition] License 降级为社区版（原因：${reasonDescription(reason)}，文件：${file}）——不阻塞启动，基础功能可用`);
  }
  // 剩余天数：纯日期差（今天 0 天 → 「将于 0 天后到期」即今天到期）；买断为 9999-12-31 的超大值，由展示层按类型显示「永久」
  const daysLeft = lic ? Math.round((Date.parse(lic.expires_at) - Date.parse(localDateStr() + 'T00:00:00Z')) / 86400000) : null;
  const maintenanceDaysLeft = lic && lic.maintenance_until ? Math.round((Date.parse(lic.maintenance_until) - Date.parse(localDateStr() + 'T00:00:00Z')) / 86400000) : null;
  cache = {
    edition,
    name: EDITIONS[edition].name,
    licensed: !!lic,          // 是否持有效 License（false = 社区版降级态）
    reason,                   // ok/missing/badjson/badpubkey/badsig/badkid/badformat/badedition/expired/badbind（诊断用）
    customer: lic ? lic.customer : null,
    expires_at: lic ? lic.expires_at : null,
    key_id: lic && typeof lic.kid === 'string' ? lic.kid : null, // 签发密钥标识（仅管理员快照可见，脱敏白名单不含它）
    days_left: daysLeft,
    license_key: lic && lic.license_key ? String(lic.license_key).slice(0, 8) + '…' : null, // 前缀展示（防完整 key 泄露）
    // ---- V3 商业授权字段 ----
    license_type: lic ? (lic.license_type || 'subscription') : null, // perpetual/subscription/trial（历史 License 缺省订阅语义）
    maintenance_until: lic && lic.maintenance_until ? lic.maintenance_until : null, // 买断维保截止
    maintenance_days_left: maintenanceDaysLeft,
    upgrade_allowed: upgradeAllowedFor(lic), // 买断维保过期 → false（不影响使用，仅升级新版本需续维保）
    limits: lic && lic.limits && typeof lic.limits === 'object' ? lic.limits : null, // 数量限额（max_users 等）
    grace, // 订阅到期后处于宽限期（高级功能仍可用，提示续费）
    grace_ends: grace ? graceEnd : null,
    bind_matched: lic ? bindInfo.matched : null, // 命中的绑定项（诊断用）
    bind_skipped: lic ? bindInfo.skipped : [],
  };
  return { ...cache };
}

/** 当前版本快照（含 License 元信息；首次调用触发加载，此后走缓存） */
function currentEdition() {
  return cache ? { ...cache } : loadLicense();
}

/** 热加载：License 文件更新 / LICENSE_PUBKEY_HEX 环境变量变更后调用（清缓存重读重验） */
function refreshLicense() {
  return loadLicense();
}

/** 特性开关：当前版本是否含某特性（License 决定部署级功能可用性） */
function hasFeature(feature) {
  return (EDITIONS[currentEdition().edition].features || []).includes(feature);
}

/** Express 中间件：无权返回 body code=403（HTTP 200，与 plans.js 402 软约束同风格，前端统一按 code 分支处理）；
 *  确定特性实现后在该路由挂 requireFeature('xxx') 即生效——已从部署级特性表移除未实现的 ldap 与 tenant 声明（P0-4，2026-11-11）；
 *  audit_flow 保留（审核流已有完整实现） */
function requireFeature(feature) {
  return (req, res, next) => {
    if (hasFeature(feature)) return next();
    const cur = currentEdition();
    // 升级引导指向该特性所属最低版本（决策表按低→高序声明，find 首个命中即最低档）
    const target = Object.values(EDITIONS).find((e) => e.features.includes(feature));
    res.json({
      code: 403,
      msg: `该功能需要${target ? target.name : '更高版本'}授权（当前：${cur.name}）`,
      data: { upgrade_hint: true, feature, edition: cur.edition },
    });
  };
}

/** 启动横幅文本：如「专业版（License 到期 2027-10-31，剩余 365 天）」/「社区版（未配置 License）」
 *  V3：买断显示「永久有效（维保至 X）」；宽限期显示宽限截止 */
function editionBanner() {
  const cur = currentEdition();
  if (!cur.licensed) return cur.reason === 'missing' ? '社区版（未配置 License）' : `社区版（License 无效已降级：${reasonDescription(cur.reason)}）`;
  if (cur.license_type === 'perpetual') {
    return `${cur.name}（买断·永久有效${cur.maintenance_until ? `，维保至 ${cur.maintenance_until}` : ''}）`;
  }
  if (cur.grace) return `${cur.name}（订阅已到期，宽限期至 ${cur.grace_ends}，请尽快续费）`;
  return `${cur.name}（License 到期 ${cur.expires_at}，剩余 ${cur.days_left} 天）`;
}

/** 到期提醒：剩余 30 天内每日一次向全体管理员写站内通知（当日同标题去重；写库失败只 warn 不抛错）。
 *  V2.2 审查加固（R1）：首行 refreshLicense() 重读文件重验——否则每 24h 调度读的都是启动时刻快照，
 *  长期运行进程中过期 License 永不降级、30 天提醒窗口冻结（过期降级是五路径中唯一需要运行态生效的）；
 *  V2.2 审查加固（Y5）：通知发给全部启用管理员而非硬编码 'admin'（多管理员/自定义用户名部署才有人可见） */
function checkExpiryNotice() {
  try {
    const cur = refreshLicense(); // R1 修复：重读重验，运行态过期即时降级
    const { db, now } = require('../db'); // 懒加载：本模块被无 DB 场景（纯函数测试）引用时不触发建库
    const dal = require('./dal'); // 同理懒加载：scripts/issue-license.js 与 verify-license.js 引入本模块做纯验签，签发机上不得连锁建库
    const admins = dal.q("SELECT username FROM users WHERE role='admin' AND status=1");
    if (!admins.length) return false;
    // V3：买断授权不提醒「到期」（永不降级），但维保期 30 天内提醒续维保（升级新版本资格）
    if (cur.licensed && cur.license_type === 'perpetual') {
      if (cur.maintenance_days_left == null || cur.maintenance_days_left < 0 || cur.maintenance_days_left > 30) return false;
      const title = `产品维保将于 ${cur.maintenance_days_left} 天后到期`;
      const dup = dal.getq(`SELECT id FROM notifications WHERE username=? AND title=? AND created_at >= datetime('now','localtime','start of day')`, [admins[0].username, title]);
      if (dup) return false;
      const content = `${cur.name}（买断）维保服务将于 ${cur.maintenance_until}（${cur.maintenance_days_left} 天后）到期。到期不影响当前版本使用（永久可用），仅升级新版本需续订维保服务，请联系供应商。`;
      for (const a of admins) dal.runq('INSERT INTO notifications (username,title,content,type,link,is_read,created_at) VALUES (?,?,?,\'system\',\'\',0,?)', [a.username, title, content, now()]);
      return true;
    }
    if (!cur.licensed || cur.days_left == null || cur.days_left < 0 || cur.days_left > 30) return false;
    const title = `License 将于 ${cur.days_left} 天后到期`;
    // 当日去重：同一天多次调度（重启/手动触发）不重复打扰
    const dup2 = dal.getq(`SELECT id FROM notifications WHERE username=? AND title=? AND created_at >= datetime('now','localtime','start of day')`, [admins[0].username, title]);
    if (dup2) return false;
    const content = `${cur.name} License 将于 ${cur.expires_at}（${cur.days_left} 天后）到期，请联系供应商续期并替换 data/license.json；到期后平台将降级为社区版（基础功能可用，高级特性关闭）。`;
    for (const a of admins) dal.runq('INSERT INTO notifications (username,title,content,type,link,is_read,created_at) VALUES (?,?,?,\'system\',\'\',0,?)', [a.username, title, content, now()]);
    return true;
  } catch (e) {
    console.warn('[edition] 到期提醒写入失败（不影响运行）：' + e.message);
    return false;
  }
}

// V2.3 审查加固（P2-4/S2-4）：publicKeyFromHex / localDateStr 一并导出——scripts/verify-license.js 复用而非照抄，
// 消灭 SPKI 封装与日期算式的双实现漂移（轮换自检工具与服务端验签必须同源）
// V3 2026-12-03：新增 machineFingerprint/verifyBind/GRACE_DAYS/LICENSE_TYPES 导出（工具链与管理页复用）
module.exports = { EDITIONS, LICENSE_TYPES, GRACE_DAYS, currentEdition, hasFeature, requireFeature, refreshLicense, checkExpiryNotice, getPublicKeyHex, getPublicKeys, resolveKeyring, verifySignature, editionBanner, canonicalOf, reasonDescription, publicKeyFromHex, localDateStr, machineFingerprint, verifyBind, upgradeAllowedFor, LEGACY_PUBKEY_HEXES };
