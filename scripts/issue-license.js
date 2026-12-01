/** License 命令行签发工具（V2.2 #8 2026-10-31；AR-4 2026-12-01 增 kid / 私钥口令加密 / 签发台账）
 *  只在签发机运行，私钥绝不进仓库、绝不部署到服务器。私钥托管全流程见 docs/AR-4签发机私钥托管方案.md。
 *  用法：node scripts/issue-license.js --private-key ~/license-signing/prod.key --kid k2027-01 \
 *          --customer "客户公司" --edition professional --days 365 [--passphrase <口令>] [--out <path>]
 *    --private-key  私钥路径（默认 ~/license-signing/license-private.key）；文件不存在时自动生成 Ed25519 密钥对：
 *                   私钥写入该路径（chmod 600），公钥 hex 打印到 stderr——请以 {kid, hex} 追加到
 *                   src-server/lib/edition.js 的 BUILTIN_PUBLIC_KEYS（或部署机应急设 LICENSE_PUBKEY_HEX）
 *    --kid          密钥标识（1~32 位字母/数字/._-；写入 License 供验签端选钥，不参与签名）。
 *                   缺省读 <私钥路径>.kid 旁路文件，再缺省 'k1'——首次签发建议显式指定，轮换必填新值
 *    --passphrase   私钥口令（也可用环境变量 LICENSE_KEY_PASSPHRASE，避免口令留在 shell history）；
 *                   生成私钥时提供则落盘为加密 PEM（aes-256-cbc）；读取加密私钥时必须提供
 *    --customer     客户标识（必填，展示与防串货）
 *    --edition      community / professional / enterprise（默认 professional）
 *    --days         有效期天数（必填；测试过期场景可传负数）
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
const args = parseArgs(process.argv.slice(2));

const edition = String(args.edition || 'professional');
if (!VALID_EDITIONS.includes(edition)) fail(`--edition 非法：${edition}（可选 ${VALID_EDITIONS.join(' / ')}）`);
const customer = String(args.customer || '').trim();
if (!customer) fail('--customer 不能为空（License 客户标识，用于展示与防串货）');
const days = Number(args.days);
if (!Number.isFinite(days)) fail('--days 需为数字（有效期天数；测试过期场景可用负数）');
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

// ---- 签发（issued_at 当天起算，expires_at = 当天 + days；到期日当天仍有效）----
function localDateStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const issued_at = localDateStr();
const expires = new Date();
expires.setDate(expires.getDate() + days);
const expires_at = localDateStr(expires);
const license_key = crypto.randomBytes(16).toString('hex'); // 32 位随机 hex（展示仅前缀）

// canonical：五字段按字母序键（customer/edition/expires_at/issued_at/license_key）——签发端手工展开保持独立实现。
// kid 有意不参与签名：它只是验签端的选钥提示，纳入会破坏全部历史 License 的签名串（见 lib/edition.js verifySignature）
const canonical = JSON.stringify({ customer, edition, expires_at, issued_at, license_key });
const signature = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('hex');
const license = { customer, edition, issued_at, expires_at, license_key, kid, signature };

// 护栏：与验证端 canonicalOf 交叉校验（两端同规则；漂移在此暴露而不是签出废票）
const { canonicalOf } = require('../src-server/lib/edition');
if (canonicalOf(license) !== canonical) fail('canonical 序列化与验证端（lib/edition.js canonicalOf）不一致，请检查两端字段排序');

/** 签发台账：JSONL 追加，记录「谁在何时用什么钥给谁签了什么」——私钥口令一律不落盘 */
function writeLedger(outFile) {
  if (args['no-ledger']) return;
  if (args.ledger === true) fail('--ledger 需要跟台账文件路径（默认 ~/license-signing/issue-ledger.jsonl）');
  const ledger = path.resolve(String(args.ledger || path.join(process.env.HOME || process.cwd(), 'license-signing', 'issue-ledger.jsonl')));
  const row = {
    ts: new Date().toISOString(), kid, customer, edition, issued_at, expires_at,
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
const summary = `✅ 已签发 ${edition} License（客户：${customer}，kid：${kid}，有效期至 ${expires_at}）`;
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