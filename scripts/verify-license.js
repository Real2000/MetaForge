/** License 独立验证工具（V2.3 2026-10-31；AR-4 2026-12-01 支持 kid 多公钥 keyring）
 *  生产公钥轮换后的部署机自检，不依赖服务进程与数据目录。
 *  用法：
 *    node scripts/verify-license.js --file data/license.json
 *    node scripts/verify-license.js --file data/license.json --pubkey <新公钥hex>
 *      --file    License JSON 路径（必填；独立读取该指定文件——绝不调用 lib/edition.js 的
 *                refreshLicense/currentEdition，那两个读的是服务数据目录的 data/license.json）
 *      --pubkey  验签公钥 hex（可选；不传则用 lib/edition.js 生效公钥表——内置 keyring 或
 *                LICENSE_PUBKEYS/LICENSE_PUBKEY_HEX 覆盖值）
 *  轮换自检场景（配套 docs/AR-4签发机私钥托管方案.md）：
 *    签发机新钥签发 License → 新公钥 {kid, hex} 随版本进 keyring（或应急设 LICENSE_PUBKEYS）→
 *    将 license.json 放入 data/ → 先用本工具验证签名链路无误 → 再重启或 POST /api/edition/reload 生效。
 *  验签/字段校验/到期判断与 lib/edition.js loadLicense 同口径（直接复用其导出
 *  verifySignature/resolveKeyring/canonicalOf/reasonDescription/publicKeyFromHex/localDateStr——
 *  消灭照抄双实现漂移；keyring 选钥规则也与服务端完全一致）。
 *  退出码：0 = 有效 / 1 = 无效（便于部署脚本串联：`verify ... && 重启` 才继续上线动作）。
 *  零第三方依赖（process.argv 手动解析，风格对齐 scripts/issue-license.js）。
 */
const fs = require('fs');
const path = require('path');
const { EDITIONS, resolveKeyring, verifySignature, reasonDescription, publicKeyFromHex, localDateStr } = require('../src-server/lib/edition');

// argv 手动解析：--key value 成对出现（value 不以 -- 开头）；裸开关按 true 收集（照抄 scripts/issue-license.js）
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

// ---- 参数与公钥来源 ----
const args = parseArgs(process.argv.slice(2));
if (!args.file || args.file === true) fail('用法：node scripts/verify-license.js --file <license.json路径> [--pubkey <hex>]（详见文件头注释）');
if (args.pubkey === true) fail('--pubkey 需要跟公钥 hex 值（32 字节 = 64 个十六进制字符）');
// V2.3 审查加固（P1-1）：显式传空串直接拦截而非静默回退默认公钥——轮换场景 shell 变量未定义时
// `--pubkey "$NEW_HEX"` 展开为空，若回退 env/内置旧钥会「验旧钥绿灯放行」伪造自检通过（已实证误报路径）
if (args.pubkey !== undefined && !String(args.pubkey).trim()) fail('--pubkey 不能为空（若要使用环境变量/内置公钥请省略该参数）');
const file = path.resolve(String(args.file));

/** 公钥来源：--pubkey 单钥优先；否则走生效 keyring（与服务端同一解析口径） */
function resolveVerifyKeys() {
  if (args.pubkey) {
    const hex = String(args.pubkey).trim();
    try { publicKeyFromHex(hex); } catch { return { keys: [], source: '命令行 --pubkey 参数', error: '--pubkey 不是合法公钥 hex' }; }
    return { keys: [{ kid: 'cli', hex }], source: '命令行 --pubkey 参数', error: null };
  }
  return resolveKeyring();
}
const ring = resolveVerifyKeys();

// ---- 独立验证（与 lib/edition.js loadLicense 同判定序：存在性 → 公钥 → JSON → 验签 → 档位 → 字段形态 → 到期）----
let reason = 'ok';
let lic = null;

if (!fs.existsSync(file)) {
  reason = 'missing';
} else if (ring.error) {
  reason = 'badpubkey'; // 公钥表非法：不读文件不验签（fail-closed），区别于 badsig
} else {
  try {
    lic = JSON.parse(fs.readFileSync(file, 'utf8'));
    const verdict = verifySignature(ring.keys, lic, { ignoreKid: !!args.pubkey }); // 有 kid 按 kid 选钥，无 kid 遍历全表；--pubkey 已锁定单一信任源故忽略 kid
    if (verdict !== 'ok') { reason = verdict; lic = null; }
    else if (!EDITIONS[lic.edition]) { reason = 'badedition'; lic = null; }
    else if (typeof lic.customer !== 'string' || !lic.customer.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(String(lic.expires_at || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(lic.issued_at || ''))) {
      reason = 'badformat'; lic = null; // 签名有效但字段形态非法（防御：签发端 bug / 手工改字段后重签）
    }
    else if (String(lic.expires_at) < localDateStr()) { reason = 'expired'; lic = null; } // 到期日当天仍有效（< 今天才算过期）
  } catch { reason = 'badjson'; lic = null; }
}

// ---- 人类可读结果 + 退出码 ----
console.error(`验签文件：${file}`);
const ringDesc = ring.keys.length
  ? ring.keys.map((k) => `${k.kid}（${k.hex.slice(0, 8)}…${k.hex.slice(-8)}）`).join('、')
  : '无可用公钥';
console.error(`验签公钥：${ringDesc}｜来源：${ring.source}`);
if (lic) {
  // 剩余天数：纯日期差（今天 0 天 → 「剩余 0 天」即今天到期）——算式同 lib/edition.js
  const daysLeft = Math.round((Date.parse(lic.expires_at) - Date.parse(localDateStr() + 'T00:00:00Z')) / 86400000);
  const kidDesc = typeof lic.kid === 'string' && lic.kid ? lic.kid : '（无 kid，全表遍历验签）';
  console.log(`✅ ${EDITIONS[lic.edition].name}，客户 ${lic.customer}，到期 ${lic.expires_at}，剩余 ${daysLeft} 天，kid：${kidDesc}`);
  process.exit(0);
} else {
  console.error(`❌ License 无效（部署将降级为社区版）——降级原因：${reasonDescription(reason)}`);
  process.exit(1);
}