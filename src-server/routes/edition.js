/** 版本 / License 管理端点（V2.3 Y7 2026-10-31）：License 文件替换后免重启生效
 *  对标 MaxKB 专业版「上传 License 即切换版本」体验——本路由把 lib/edition.js 的运行态能力暴露为 HTTP：
 *  - GET  /api/edition          当前版本快照（登录即可访问）：
 *                               普通用户返回脱敏字段（edition/name/licensed/reason/days_left）；
 *                               管理员（role=admin）额外返回 customer/expires_at/license_key（完整快照）。
 *  - POST /api/edition/reload   热重载 License（仅管理员）：清缓存重读 data/license.json 重验签，
 *                               License 文件替换后无需重启进程即生效。
 *  安全口径：
 *  - reload 是管理操作必须审计——写 op_logs（action='License热重载'，detail 记重载后版本与原因/到期），
 *    私有化部署下「谁在何时把部署切到哪个版本」是商用授权的追溯链；
 *  - GET 对普通用户脱敏——customer/到期日/License 编号属授权商业信息，防普通用户探测授权详情
 *    （license_key 本身在 lib/edition.js 即只留前缀展示，双层防泄露）。
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const dal = require('../lib/dal'); // BE-C1 统一查询出口（方言翻译，租户收敛见 tenantWhere）
const { db, now } = require('../db');
const { auth } = require('../lib/auth');
const { currentEdition, refreshLicense, reasonDescription, resolveKeyring, verifySignature, machineFingerprint } = require('../lib/edition');

/** 数据目录解析（与 lib/edition.js 同款环境变量逻辑；此处仅写指纹/许可文件，不触发模块内部状态） */
function resolveDataDirSafe() {
  return process.env.AGENT_DATA_DIR || path.join(__dirname, '..', '..', 'data');
}

const router = express.Router();
router.use(auth); // 登录即可访问（读版本状态无越权面；reload 路由内再收紧到管理员）

/** 普通用户脱敏快照：不含 customer/expires_at/license_key/days_left（防探测授权商业信息）
 *  V2.3 审查加固（P1-3/S2-2）：days_left 移出白名单——剩余天数可反推到期日（今天+days_left 即 expires_at），
 *  掩 expires_at 却暴露其等价信息与脱敏目标自相矛盾；前端当前无 days_left 消费者，零 UI 回归 */
function maskedSnapshot(cur) {
  return { edition: cur.edition, name: cur.name, licensed: cur.licensed, reason: cur.reason };
}

/* ---------------- 版本快照 ---------------- */
router.get('/', (req, res) => {
  const cur = currentEdition();
  // V3：附当前版本发布日——买断客户可对照维保截止判断升级资格（upgrade_allowed 已在快照内）
  let releaseDate = null;
  try { releaseDate = require('../lib/version').RELEASE_DATE || null; } catch { }
  // 管理员返回完整快照（含 customer/expires_at/license_key 前缀），普通用户脱敏
  res.json({ code: 0, data: req.user.role === 'admin' ? { ...cur, release_date: releaseDate } : maskedSnapshot(cur) });
});

/* ---------------- License 热重载（仅管理员） ---------------- */
router.post('/reload', (req, res) => {
  if (req.user.role !== 'admin') {
    return res.json({ code: 403, msg: '仅管理员可热重载 License' });
  }
  const cur = refreshLicense();
  // 审计 detail 口径：有效 License 记「专业版（到期 2027-10-31）」；降级态记「社区版（原因：未找到 license.json）」
  const detail = cur.licensed
    ? `${cur.name}（到期 ${cur.expires_at}）`
    : `社区版（原因：${reasonDescription(cur.reason)}）`;
  try {
    dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, 'License热重载', detail, req.ip, now()]);
  } catch (e) {
    console.warn('[edition] 热重载审计写入失败（不影响重载结果）：' + e.message);
    // V2.3 审查加固（S3-3）：双通道痕迹——op_logs 写失败时补写 err_logs（不同表更可能成功），
    // 避免磁盘满/锁等存储异常时热重载操作完全无痕
    try { dal.runq('INSERT INTO err_logs (source,message,created_at) VALUES (?,?,?)', ['edition', `License热重载审计写入失败（${req.user.username}：${detail}）：${e.message}`, now()]); } catch { }
  }
  res.json({ code: 0, msg: 'License 已热重载', data: cur }); // 管理员视角完整快照
});

/* ---------------- V3 商业化授权：本机指纹（管理员） ----------------
 * 私有化买断默认绑定域名（防一套授权装多台）。客户部署后在此页拿到指纹发给签发方，
 * 或先配好对外域名再签发。域名写 data/fingerprint.json（600），无需改环境变量重启容器。 */
router.get('/fingerprint', (req, res) => {
  if (req.user.role !== 'admin') return res.json({ code: 403, msg: '仅管理员可查看本机指纹' });
  res.json({ code: 0, data: machineFingerprint() });
});

router.post('/fingerprint', (req, res) => {
  if (req.user.role !== 'admin') return res.json({ code: 403, msg: '仅管理员可配置本机指纹' });
  const domain = String((req.body && req.body.domain) || '').trim().toLowerCase();
  // 域名语法校验（允许 localhost / IPv4 / 常规域名；拒绝含路径/空格等噪声）
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$|^(\d{1,3}\.){3}\d{1,3}$|^localhost$/.test(domain)) {
    return res.json({ code: 400, msg: '域名格式非法（示例：metaforge.customer.com）' });
  }
  try {
    const dir = resolveDataDirSafe();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'fingerprint.json'), JSON.stringify({ domain }, null, 2), { mode: 0o600 });
    try { dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '配置部署域名', domain, req.ip, now()]); } catch { }
    res.json({ code: 0, msg: '域名已保存，License 绑定校验即时生效', data: machineFingerprint() });
  } catch (e) {
    res.json({ code: 500, msg: '写入失败：' + e.message });
  }
});

/* ---------------- V3 商业化授权：上传激活 License（管理员） ----------------
 * 对标 MaxKB「上传 License 即切换版本」体验，卖点：客户拿到 license.json 后在后台一键激活。
 * 安全口径：
 *  - 只接受验签通过的 License 落盘——验签失败（badsig/badkid/badpubkey）直接拒绝，
 *    防止误传/恶意 JSON 覆盖现有有效授权；
 *  - 验签通过但业务校验不过（绑定不符/已过期/格式异常）→ 落盘并返回警告状态，
 *    管理员可自行修正（配域名/续期）后热重载，而非黑盒拒绝；
 *  - 落盘后 refreshLicense() 热加载，全站即时生效（无需重启）。 */
router.post('/upload', (req, res) => {
  if (req.user.role !== 'admin') return res.json({ code: 403, msg: '仅管理员可上传 License' });
  let lic = req.body && req.body.license;
  if (typeof lic === 'string') {
    try { lic = JSON.parse(lic); } catch { return res.json({ code: 400, msg: 'License 内容不是合法 JSON' }); }
  }
  if (!lic || typeof lic !== 'object' || Array.isArray(lic)) return res.json({ code: 400, msg: '缺少 License 内容（body.license 为 JSON 对象或字符串）' });
  const keyring = resolveKeyring();
  if (keyring.error) return res.json({ code: 400, msg: `本机公钥配置异常，无法验签：${keyring.error}` });
  const verdict = verifySignature(keyring.keys, lic);
  if (verdict !== 'ok') {
    const why = verdict === 'badkid'
      ? 'License 由更新版本的平台密钥签发，请先升级平台到对应版本'
      : '验签失败（内容被篡改或公私钥不匹配）——未写入任何文件，现有授权保持不变';
    return res.json({ code: 400, msg: why });
  }
  // 验签通过 → 落盘（后续完整校验由 refreshLicense 统一执行，规则与服务端完全同源）
  try {
    const dir = resolveDataDirSafe();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'license.json');
    // 覆盖前留一份 .bak 便于回滚（仅保留一份，防止无限膨胀）
    if (fs.existsSync(target)) {
      try { fs.copyFileSync(target, target + '.bak'); } catch { }
    }
    fs.writeFileSync(target, JSON.stringify(lic, null, 2) + '\n', { mode: 0o600 });
    const cur = refreshLicense();
    try {
      const detail = cur.licensed
        ? `${cur.name}·${{ perpetual: '买断', subscription: '订阅', trial: '试用' }[cur.license_type] || cur.license_type || '订阅'}（客户 ${cur.customer}，到期 ${cur.expires_at}）`
        : `上传后降级社区版（原因：${reasonDescription(cur.reason)}）`;
      dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '上传License', detail, req.ip, now()]);
    } catch { }
    // 业务校验未过（绑定不符/过期/格式）→ 成功落盘但明确警告，让管理员自助修正
    if (!cur.licensed) {
      return res.json({ code: 0, msg: `License 已写入，但当前仍未生效：${reasonDescription(cur.reason)}`, data: cur });
    }
    // 绑定项因本机未配置域名被跳过时必须显式提醒——否则「绑定别人的域名」的票会被静默激活，
    // 商业绑定防线形同虚设（fail-open 允许激活，但运营需知情并补配域名）
    const skippedTip = (cur.bind_skipped && cur.bind_skipped.length)
      ? `（⚠️ 本票绑定了 ${cur.bind_skipped.join('、')}，但本机未配置对外域名，绑定校验被跳过——请尽快在本页配置域名以确保授权绑定有效）`
      : '';
    res.json({ code: 0, msg: 'License 已激活并即时生效' + skippedTip, data: cur });
  } catch (e) {
    res.json({ code: 500, msg: '写入失败：' + e.message });
  }
});

module.exports = router;