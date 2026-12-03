/** License 命令行签发工具（V2.2 #8 2026-10-31；AR-4 2026-12-01 增 kid / 私钥口令加密 / 签发台账；
 *  V3 2026-12-03 商业授权模式：买断 perpetual / 包周期 subscription / 试用 trial）
 *  只在签发机运行，私钥绝不进仓库、绝不部署到服务器。私钥托管全流程见 docs/AR-4签发机私钥托管方案.md。
 *  用法示例：
 *   私有化买断（永久 + 1 年维保 + 域名绑定）：
 *     node scripts/issue-license.js --private-key ~/license-signing/prod.key --kid k2026-11 \
 *       --customer "客户公司" --edition professional --type perpetual --maintenance-days 365 \
 *       --bind domain:customer.com --out customer.json
 *   包周期订阅（年付/月付）：
 *     node scripts/issue-license.js ... --type subscription --months 12（或 --days 365；月付 --months 1）
 *   试用：
 *     node scripts/issue-license.js ... --type trial --days 30
 *  参数：
 *    --private-key  私钥路径（默认 ~/license-signing/license-private.key）；文件不存在时自动生成 Ed25519 密钥对
 *    --kid          密钥标识（1~32 位字母/数字/._-；写入 License 供验签端选钥，不参与签名）
 *    --passphrase   私钥口令（或环境变量 LICENSE_KEY_PASSPHRASE，避免口令留在 shell history）
 *    --customer     客户标识（必填，展示与防串货）
 *    --edition      community / professional / enterprise（默认 professional）
 *    --type         perpetual（买断）/ subscription（包周期，默认）/ trial（试用）
 *    --days         有效期天数（订阅/试用；与 --months 二选一，买断时忽略）
 *    --months       有效期月数（订阅/试用；按月精确加，与 --days 二选一）
 *    --maintenance-days  买断维保天数（默认 365；传 0 = 不写维保字段即不限制升级）
 *    --bind         部署绑定，逗号分隔：domain:customer.com,host:srv-01（可选，防单证多机）
 *    --limits       数量限额，逗号分隔 k=v：max_users=500,max_tenants=5（可选）
 *    --out          License JSON 输出路径（不传则打印到 stdout，便于管道）
 *    --ledger       签发台账路径（默认 ~/license-signing/issue-ledger.jsonl，0600 JSONL 追加）
 *    --no-ledger    本次不写台账（应急签发；台账缺行会削弱授权追溯，非必要勿用）
 *  零第三方依赖（process.argv 手动解析）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// argv 手动解析：--key value 成对出现（value 不以 -- 开头）；裸开关按 true 收集
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out[a.slice(2)] = next; i++; }
      else out[a.slice(2)] = true;
    }
  }
  return out;
}

function fail(msg) { console.error('❌ ' + msg); process.exit(1); }

const KID_RE = /^[A-Za-z0-9._-]{1,32}$/; // kid 会进 JSON 与日志，限字符集防注入/不可见字符
const VALID_EDITIONS = ['community', 'professional', 'enterprise'];
const VALID_TYPES = ['perpetual', 'subscription', 'trial'];
const args = parseArgs(process.argv.slice(2));

const edition = String(args.edition || 'professional');
if (!VALID_EDITIONS.includes(edition)) fail(`--edition 非法：${edition}（可选 ${VALID_EDITIONS.join(' / ')}）`);
const customer = String(args.customer || '').trim();
if (!customer) fail('--customer 不能为空（License 客户标识，用于展示与防串货）');
// V3 授权类型：perpetual 买断 / subscription 包周期（默认，兼容历史行为）/ trial 试用
const licenseType = String(args.type || 'subscription');
if (!VALID_TYPES.includes(licenseType)) fail(`--type 非法：${licenseType}（可选 ${VALID_TYPES.join(' / ')}）`);
// 有效期：--days 与 --months 二选一（买断忽略二者，expires_at 固定 9999-12-31）
if (args.days === true || args.months === true) fail('--days / --months 需要跟数值');
const hasDays = args.days !== undefined;
const hasMonths = args.months !== undefined;
if (hasDays && hasMonths) fail('--days 与 --months 二选一，不能同时指定');
const days = hasDays ? Number(args.days) : null;
const months = hasMonths ? Number(args.months) : null;
if (hasDays && !Number.isFinite(days)) fail('--days 需为数字（有效期天数；测试过期场景可用负数）');
if (hasMonths && (!Number.isFinite(months) || months <= 0)) fail('--months 需为正数（有效期月数）');
if (licenseType !== 'perpetual' && !hasDays && !hasMonths) fail('订阅/试用必须指定有效期：--days 或 --months');
// 买断维保：默认 365 天；0 = 不写维保字段（不限制升级）
let maintenanceDays = 365;
if (args['maintenance-days'] !== undefined) {
  if (args['maintenance-days'] === true) fail('--maintenance-days 需要跟数值（默认 365；0 = 不限制升级）');
  maintenanceDays = Number(args['maintenance-days']);
  if (!Number.isFinite(maintenanceDays) || maintenanceDays < 0) fail('--maintenance-days 需为非负数字');
}
// 部署绑定：domain:xxx,host:yyy 逗号分隔（可选）
const bind = args.bind === undefined ? null : String(args.bind === true ? '' : args.bind).split(',').map((s) => s.trim()).filter(Boolean);
if (bind && args.bind === true) fail('--bind 需要跟绑定项（如 domain:customer.com 或 host:srv-01，逗号分隔）');
if (bind && bind.some((b) => !/^(domain|host):.+$/i.test(b))) fail(`--bind 项须为 domain:xxx 或 host:xxx 形态：${bind.join(',')}`);
// 数量限额：max_users=500,max_tenants=5（可选）
let limits = null;
if (args.limits !== undefined) {
  if (args.limits === true) fail('--limits 需要跟 k=v 列表（如 max_users=500,max_tenants=5）');
  limits = {};
  for (const seg of String(args.limits).split(',').map((s) => s.trim()).filter(Boolean)) {
    const eq = seg.indexOf('=');
    if (eq <= 0) fail(`--limits 项须为 k=v 形态：${seg}`);
    const k = seg.slice(0, eq).trim();
    const v = Number(seg.slice(eq + 1).trim());
    if (!/^[a-z_][a-z0-9_]*$/i.test(k) || !Number.isFinite(v) || v < 0) fail(`--limits 项非法：${seg}`);
    limits[k] = v;
  }
  if (!Object.keys(limits).length) fail('--limits 解析后为空');
}
const keyPath = path.resolve(args['private-key'] || path.join(process.env.HOME || process.cwd(), 'license-signing', 'license-private.key'));

// 护栏：阻止在仓库目录内签发（私钥绝不进仓库）
const repoGit = path.join(process.cwd(), '.git');
const cwd = process.cwd();
if (fs.existsSync(repoGit) && keyPath.startsWith(cwd + path.sep)) {
  // 若用户指定了仓库内的路径才阻止；HOME 路径下自动生成的密钥在仓库外则放行
  if (!keyPath.startsWith(path.join(process.env.HOME || '~', 'license-signing'))) {
    fail(`私钥路径（${keyPath}）在当前仓库内！请将签发工具和私钥移到仓库外的独立签发机目录（如 ~/license-signing/）。`);
  }
}

// ---- 口令：--passphrase 优先，环境变量兜底（避免口令进 shell history）----
if (args.passphrase === true) fail('--passphrase 需要跟口令值（或改用环境变量 LICENSE_KEY_PASSPHRASE 不落 shell history）');
const passphrase = String(args.passphrase || process.env.LICENSE_KEY_PASSPHRASE || '');

// ---- kid 解析：--kid > <私钥路径>.kid 旁路文件 > 'k1' ----
function resolveKid() {
  if (args.kid === true) fail('--kid 需要跟密钥标识值（如 k2027-01）');
  const explicit = String(args.kid || '').trim();
  if (explicit) {
    if (!KID_RE.test(explicit)) fail(`--kid 非法：${explicit}（允许字母/数字/./_/-，1~32 字符）`);
    return explicit;
  }
  const side = keyPath + '.kid';
  if (fs.existsSync(side)) {
    const v = fs.readFileSync(side, 'utf8').trim();
    if (KID_RE.test(v)) return v;
    console.error(`⚠️ 忽略非法的 kid 旁路文件（${side}）：内容需匹配 ${KID_RE}`);
  }
  return 'k1';
}
const kid = resolveKid();

/** 读取或首次生成私钥。加密私钥未给口令时直接失败（不静默降级为未加密） */
function loadOrCreatePrivateKey() {
  if (fs.existsSync(keyPath)) {
    const pem = fs.readFileSync(keyPath, 'utf8');
    const encrypted = /ENCRYPTED PRIVATE KEY/.test(pem);
    if (encrypted && !passphrase) fail(`私钥已加密（${keyPath}），请用 --passphrase 或环境变量 LICENSE_KEY_PASSPHRASE 提供口令`);
    try {
      return { privateKey: crypto.createPrivateKey({ key: pem, ...(encrypted ? { passphrase } : {}) }), created: false, encrypted };
    } catch (e) {
      fail(`私钥解析失败（${keyPath}）：${e.message}${encrypted ? '——请确认口令是否正确' : ''}`);
    }
  }
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  // 有口令则落盘即加密：口令泄露面远小于「明文 PEM 被同步盘/备份/误提交带走」
  const opts = { type: 'pkcs8', format: 'pem' };
  if (passphrase) { opts.cipher = 'aes-256-cbc'; opts.passphrase = passphrase; }
  fs.writeFileSync(keyPath, privateKey.export(opts), { mode: 0o600 });
  return { privateKey, created: true, encrypted: !!passphrase };
}

const { privateKey, created, encrypted } = loadOrCreatePrivateKey();
// 公钥统一从私钥派生：读取既有钥时无需旁路记录，杜绝「私钥与公钥配错对」的低级事故
const pubHex = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
const pubFp = crypto.createHash('sha256').update(Buffer.from(pubHex, 'hex')).digest('hex').slice(0, 16);

if (created) {
  fs.writeFileSync(keyPath + '.kid', kid + '\n', { mode: 0o600 }); // 旁路记录 kid，后续签发自动沿用
  console.error(`🔑 已生成新密钥对：${keyPath}（${encrypted ? '加密 PEM，' : ''}600 权限，请妥善保管，绝不提交仓库/上传服务器）`);
  console.error(`   kid：${kid}（已写入 ${keyPath}.kid）｜公钥指纹：${pubFp}`);
  console.error('   公钥 hex（请以 {kid, hex} 追加到 src-server/lib/edition.js 的 BUILTIN_PUBLIC_KEYS）：');
  console.error(`   ${pubHex}`);
} else if (!encrypted && passphrase) {
  console.error('⚠️ 现有私钥未加密，本次不会改写私钥文件（避免破坏已有备份）；如需加密请另生成新钥再轮换');
}

// ---- 签发（issued_at 当天起算；订阅/试用：expires_at = 当天 + days/月数；买断：固定 9999-12-31）----
function localDateStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const issued_at = localDateStr();
let expires_at;
if (licenseType === 'perpetual') {
  expires_at = '9999-12-31'; // 买断永久（到期判定对 perpetual 不生效，双保险）
} else {
  const expires = new Date();
  if (hasMonths) expires.setMonth(expires.getMonth() + months); // 按月精确加（年末/月末自然顺延）
  else expires.setDate(expires.getDate() + days);
  expires_at = localDateStr(expires);
}
// 买断维保截止（仅 perpetual；maintenanceDays=0 不写字段=不限制升级）
let maintenance_until = null;
if (licenseType === 'perpetual' && maintenanceDays > 0) {
  const m = new Date();
  m.setDate(m.getDate() + maintenanceDays);
  maintenance_until = localDateStr(m);
}
const license_key = crypto.randomBytes(16).toString('hex'); // 32 位随机 hex（展示仅前缀）

// canonical：固定五字段 + 可选字段（bind/license_type/limits/maintenance_until）存在才纳入，键递归排序。
// 签发端手工展开保持独立实现（与验签端同规则不同代码，漂移由下方交叉校验护栏暴露）。
// kid 有意不参与签名：它只是验签端的选钥提示，纳入会破坏全部历史 License 的签名串（见 lib/edition.js verifySignature）
const license = { customer, edition, issued_at, expires_at, license_key, kid };
if (licenseType !== 'subscription') license.license_type = licenseType; // 缺省 subscription 与历史 License 签名串一致
if (maintenance_until) license.maintenance_until = maintenance_until;
if (bind && bind.length) license.bind = bind;
if (limits) license.limits = limits;
function stableStringify(v) {
  if (Array.isArray(v)) return v.map(stableStringify);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = stableStringify(v[k]); return o; }
  return v;
}
const fixedFields = ['customer', 'edition', 'expires_at', 'issued_at', 'license_key'];
const optFields = ['bind', 'license_type', 'limits', 'maintenance_until'];
const signedFields = [...fixedFields];
for (const k of optFields) if (license[k] !== undefined && license[k] !== null) signedFields.push(k);
signedFields.sort();
const canonicalObj = {};
for (const k of signedFields) canonicalObj[k] = stableStringify(license[k]);
const canonical = JSON.stringify(canonicalObj);
license.signature = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('hex');

// 护栏：与验证端 canonicalOf 交叉校验（两端同规则；漂移在此暴露而不是签出废票）
const { canonicalOf } = require('../src-server/lib/edition');
if (canonicalOf(license) !== canonical) fail('canonical 序列化与验证端（lib/edition.js canonicalOf）不一致，请检查两端字段排序');

/** 签发台账：JSONL 追加，记录「谁在何时用什么钥给谁签了什么」——私钥口令一律不落盘 */
function writeLedger(outFile) {
  if (args['no-ledger']) return;
  if (args.ledger === true) fail('--ledger 需要跟台账文件路径（默认 ~/license-signing/issue-ledger.jsonl）');
  const ledger = path.resolve(String(args.ledger || path.join(process.env.HOME || process.cwd(), 'license-signing', 'issue-ledger.jsonl')));
  const row = {
    ts: new Date().toISOString(), kid, customer, edition, license_type: licenseType, issued_at, expires_at,
    maintenance_until: maintenance_until || undefined, bind: bind || undefined, limits: limits || undefined,
    license_key_prefix: license_key.slice(0, 8), pubkey_fp: pubFp,
    out: outFile ? path.relative(path.dirname(ledger), outFile) : '(stdout)',
  };
  try {
    fs.mkdirSync(path.dirname(ledger), { recursive: true, mode: 0o700 });
    fs.appendFileSync(ledger, JSON.stringify(row) + '\n');
    fs.chmodSync(ledger, 0o600); // append 的 mode 只对新建生效，已存在文件显式收紧
    console.error(`📒 签发台账已追加：${ledger}`);
  } catch (e) {
    console.error(`⚠️ 签发台账写入失败（License 本身已生成，不影响使用）：${e.message}`);
  }
}

const out = JSON.stringify(license, null, 2);
const typeLabel = { perpetual: '买断（永久）', subscription: '包周期订阅', trial: '试用' }[licenseType];
const validDesc = licenseType === 'perpetual'
  ? `永久有效${maintenance_until ? `（维保至 ${maintenance_until}）` : '（不限制升级）'}`
  : `有效期至 ${expires_at}`;
const summary = `✅ 已签发 ${edition} ${typeLabel} License（客户：${customer}，kid：${kid}，${validDesc}）`;
if (args.out) {
  const outFile = path.resolve(String(args.out));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, out + '\n', { mode: 0o644 });
  console.error(`${summary} → ${outFile}`);
  console.error('   部署方式：将 license.json 放到部署机数据目录（data/license.json）后重启或热加载。');
  writeLedger(outFile);
} else {
  console.error(`${summary}——JSON 输出到 stdout`);
  console.log(out);
  writeLedger(null);
}