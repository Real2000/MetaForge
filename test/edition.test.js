/** 版本分级与 License 授权控制单测（V2.2 #8 2026-10-31，测试先行——先于路由接线编写）
 *  用法：node test/edition.test.js（独立可执行，不进 npm test——Tech Lead 统一收编冒烟套件）
 *  覆盖（10 条）：无文件降级 / 合法签发验签通过 / 篡改 customer 验签失败降级 / 过期降级（当天仍有效）/
 *    hasFeature 三版本矩阵 / requireFeature 403+放行两态 / 到期提醒写入 / 同日去重 /
 *    损坏 JSON 降级 / canonical 字母序独立向量 + 公钥覆盖口。
 *  测试密钥对本进程内现生成，经环境变量 LICENSE_PUBKEY_HEX 覆盖内置公钥（不走模块内置测试钥——
 *  与生产密钥轮换同口）；AGENT_DATA_DIR 指向独立临时目录（不污染生产库），结束自动清理。
 */
process.env.AGENT_DATA_DIR = require('path').join(__dirname, '..', '.temp', 'edition-test-' + Date.now());

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let passed = 0, failed = 0;
function t(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`  ✅ ${name}`); })
    .catch(e => { failed++; console.error(`  ❌ ${name}\n     ${e.message}`); });
}

(async () => {
  // 测试密钥对 + 覆盖公钥（LICENSE_PUBKEY_HEX 是测试与生产轮换共用的口）
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const PRIV = privateKey;
  const PUB_HEX = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  process.env.LICENSE_PUBKEY_HEX = PUB_HEX;

  const E = require('../src-server/lib/edition');
  const DATA_DIR = process.env.AGENT_DATA_DIR;
  const LICENSE_FILE = path.join(DATA_DIR, 'license.json');

  function localDateStr(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function dateAfter(days) { const d = new Date(); d.setDate(d.getDate() + days); return localDateStr(d); }

  /** 签发测试 License：canonical 手工按字母序键构造（不调被测 canonicalOf，防两端同源缺陷互相掩盖）。
   *  V3：固定五字段 + 可选签名字段（bind/license_type/limits/maintenance_until）存在才纳入，键递归排序 */
  function signLicense(fields) {
    const fixed = ['customer', 'edition', 'expires_at', 'issued_at', 'license_key'];
    const opt = ['bind', 'license_type', 'limits', 'maintenance_until'];
    const keys = [...fixed];
    for (const k of opt) if (fields[k] !== undefined && fields[k] !== null) keys.push(k);
    keys.sort();
    const stable = (v) => {
      if (Array.isArray(v)) return v.map(stable);
      if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = stable(v[k]); return o; }
      return v;
    };
    const o = {};
    for (const k of keys) o[k] = stable(fields[k]);
    const canonical = JSON.stringify(o);
    return { ...fields, signature: crypto.sign(null, Buffer.from(canonical, 'utf8'), PRIV).toString('hex') };
  }
  /** 写入 license.json 并热加载（模拟运维放票后刷新） */
  function writeLicense(lic) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(LICENSE_FILE, lic === null ? 'not a json' : JSON.stringify(lic, null, 2));
    return E.refreshLicense();
  }

  console.log('【1】降级链路（不锁死不裸奔）');
  await t('① 无 License 文件 → community 降级不抛错 + hasFeature 矩阵', () => {
    const cur = E.refreshLicense();
    assert.strictEqual(cur.edition, 'community', '缺失 License 应降级 community');
    assert.strictEqual(cur.licensed, false);
    assert.strictEqual(cur.reason, 'missing');
    assert.strictEqual(cur.customer, null);
    assert.strictEqual(cur.license_key, null);
    assert.strictEqual(E.hasFeature('agents'), true, 'community 基础特性照常可用（不裸奔）');
    assert.strictEqual(E.hasFeature('dingtalk'), false, 'community 无高级特性');
    assert.strictEqual(E.hasFeature('tenant'), false, 'community 无企业特性');
  });
  await t('② 合法签发 License 验签通过：edition/customer/剩余天数/license_key 前缀均正确', () => {
    writeLicense(signLicense({ customer: '测试公司', edition: 'professional', expires_at: dateAfter(365), issued_at: localDateStr(), license_key: 'ab'.repeat(16) }));
    const cur = E.currentEdition();
    assert.strictEqual(cur.edition, 'professional');
    assert.strictEqual(cur.licensed, true);
    assert.strictEqual(cur.reason, 'ok');
    assert.strictEqual(cur.customer, '测试公司');
    assert.strictEqual(cur.days_left, 365, '签发 365 天当天起算应剩整 365 天');
    assert.strictEqual(cur.expires_at, dateAfter(365));
    assert.strictEqual(cur.license_key, 'abababab…', 'license_key 仅展示前 8 位前缀（防完整 key 泄露）');
    assert.strictEqual(E.hasFeature('dingtalk'), true, '专业版含钉钉特性');
    assert.strictEqual(E.hasFeature('tenant'), false, '专业版不含租户特性');
  });
  await t('③ 篡改 customer 字段验签失败 → community 降级（reason=badsig）', () => {
    const lic = signLicense({ customer: '测试公司', edition: 'enterprise', expires_at: dateAfter(30), issued_at: localDateStr(), license_key: 'cd'.repeat(16) });
    lic.customer = '别的公司（改票）'; // 签发后篡改客户名
    const cur = writeLicense(lic);
    assert.strictEqual(cur.edition, 'community');
    assert.strictEqual(cur.reason, 'badsig');
    assert.strictEqual(cur.licensed, false);
    assert.strictEqual(cur.customer, null, '篡改票的客户名不得外泄到版本快照');
  });
  await t('④ 订阅过期：昨天到期→宽限期内保持+grace标记；到期15天→community；到期日当天仍有效', () => {
    // V3 语义：subscription 到期后 14 天宽限——昨天到期仍在宽限内，edition 保持但 grace=true
    const inGrace = writeLicense(signLicense({ customer: '宽限客户', edition: 'professional', expires_at: dateAfter(-1), issued_at: localDateStr(), license_key: 'ee'.repeat(16) }));
    assert.strictEqual(inGrace.edition, 'professional', '宽限期内 edition 应保持');
    assert.strictEqual(inGrace.licensed, true);
    assert.strictEqual(inGrace.grace, true, '应标记宽限期');
    assert.ok(inGrace.grace_ends >= dateAfter(13), `宽限截止应约为到期后 14 天：${inGrace.grace_ends}`);
    // 到期 15 天（超出 14 天宽限）→ 降级 community
    const expired = writeLicense(signLicense({ customer: '过期客户', edition: 'professional', expires_at: dateAfter(-15), issued_at: localDateStr(), license_key: 'dd'.repeat(16) }));
    assert.strictEqual(expired.edition, 'community');
    assert.strictEqual(expired.reason, 'expired');
    const lastDay = writeLicense(signLicense({ customer: '末日电晕', edition: 'professional', expires_at: localDateStr(), issued_at: localDateStr(), license_key: 'ff'.repeat(16) }));
    assert.strictEqual(lastDay.licensed, true, '到期日当天应仍有效');
    assert.strictEqual(lastDay.days_left, 0);
    assert.strictEqual(lastDay.grace, false, '到期日当天不属宽限');
  });
  await t('⑤ 损坏 JSON（非法文本）→ community 降级不抛错（reason=badjson）', () => {
    const cur = writeLicense(null); // 写入 'not a json'
    assert.strictEqual(cur.edition, 'community');
    assert.strictEqual(cur.reason, 'badjson');
    assert.strictEqual(E.hasFeature('agents'), true, '降级后基础功能不受影响');
  });

  console.log('【2】版本决策表与中间件');
  await t('⑥ hasFeature 矩阵：community 无 dingtalk / professional 有 dingtalk 无 tenant / enterprise 全有', () => {
    writeLicense(signLicense({ customer: '矩阵客户-社', edition: 'community', expires_at: dateAfter(10), issued_at: localDateStr(), license_key: '01'.repeat(16) }));
    assert.strictEqual(E.hasFeature('dingtalk'), false);
    assert.strictEqual(E.hasFeature('kb'), true);
    writeLicense(signLicense({ customer: '矩阵客户-专', edition: 'professional', expires_at: dateAfter(10), issued_at: localDateStr(), license_key: '02'.repeat(16) }));
    assert.strictEqual(E.hasFeature('dingtalk'), true, 'professional 应含 dingtalk');
    assert.strictEqual(E.hasFeature('tenant'), false, 'professional 不应含 tenant');
    assert.strictEqual(E.hasFeature('audit_flow'), false, 'professional 不应含 audit_flow');
    writeLicense(signLicense({ customer: '矩阵客户-企', edition: 'enterprise', expires_at: dateAfter(10), issued_at: localDateStr(), license_key: '03'.repeat(16) }));
    // P0-4（2026-11-11）已从特性表移除未实现的 ldap/tenant 声明，矩阵随之收敛（原断言 ldap 于此失效）
    for (const f of ['agents', 'kb', 'workflow', 'mcp', 'openapi', 'dingtalk', 'unlimited', 'audit_flow', 'priority_support']) {
      assert.strictEqual(E.hasFeature(f), true, `enterprise 应含全部特性：${f}`);
    }
  });
  await t('⑦ requireFeature 中间件：无权特性 403 + upgrade_hint / 有权特性 next() 放行', () => {
    // 当前为 enterprise（上一用例）——换回 professional 测中间档
    writeLicense(signLicense({ customer: '闸门客户', edition: 'professional', expires_at: dateAfter(20), issued_at: localDateStr(), license_key: '04'.repeat(16) }));
    let blocked = false;
    const res = { body: null, json(j) { this.body = j; return this; } };
    // P0-4 后 tenant 不再是任何版本的声明特性，用它测拦截会落到「更高版本」兜底文案；
    // 改用 audit_flow（enterprise 专属、professional 无）保持「升级引导指向最低含该特性版本」的原意
    E.requireFeature('audit_flow')(null, res, () => { blocked = true; }); // professional 无 audit_flow
    assert.strictEqual(blocked, false, '无权特性不得进入业务 handler');
    assert.strictEqual(res.body.code, 403);
    assert.strictEqual(res.body.msg, '该功能需要企业版授权（当前：专业版）', '升级引导应指向该特性所属最低版本');
    assert.deepStrictEqual(res.body.data, { upgrade_hint: true, feature: 'audit_flow', edition: 'professional' });
    let passedGate = false;
    E.requireFeature('dingtalk')({}, { json() { throw new Error('有权特性不应走 json 分支'); } }, () => { passedGate = true; });
    assert.strictEqual(passedGate, true, '有权特性应放行 next()');
  });

  console.log('【3】到期提醒（notifications）');
  await t('⑧ 快到期（29 天后）→ checkExpiryNotice 向 admin 写 notifications', () => {
    writeLicense(signLicense({ customer: '快到期客户', edition: 'enterprise', expires_at: dateAfter(29), issued_at: localDateStr(), license_key: '05'.repeat(16) }));
    const wrote = E.checkExpiryNotice();
    assert.strictEqual(wrote, true, '30 天窗口内首次应写入');
    const { db } = require('../src-server/db');
    const rows = db.prepare(`SELECT title, content FROM notifications WHERE username='admin' AND title LIKE 'License 将于%' ORDER BY id DESC LIMIT 1`).all();
    assert.ok(rows.length >= 1, '应有到期提醒通知');
    assert.ok(rows[0].title.includes('29 天'), `标题应含剩余天数：${rows[0].title}`);
    assert.ok(rows[0].content.includes(dateAfter(29)), '内容应含到期日期');
  });
  await t('⑨ 同日重复调用不重复写（当日同标题去重）', () => {
    const wrote = E.checkExpiryNotice();
    assert.strictEqual(wrote, false, '同日第二次应跳过');
    const { db } = require('../src-server/db');
    const c = db.prepare(`SELECT COUNT(*) c FROM notifications WHERE username='admin' AND title LIKE 'License 将于%'`).get().c;
    assert.strictEqual(c, 1, `当日去重后应仅 1 条（实际 ${c}）`);
  });

  console.log('【4】辅助口');
  await t('⑩ getPublicKeyHex 返回环境变量覆盖值；canonicalOf 按字母序（独立向量）', () => {
    assert.strictEqual(E.getPublicKeyHex(), PUB_HEX, 'LICENSE_PUBKEY_HEX 应覆盖内置公钥');
    const lic = { customer: 'c', edition: 'e', expires_at: 'x', issued_at: 'y', license_key: 'z', signature: 's', extra: 1 };
    // 独立预计算期望串：五字段恰好按 customer<edition<expires_at<issued_at<license_key 字母序，多余字段（signature/extra）不参与
    assert.strictEqual(E.canonicalOf(lic), JSON.stringify({ customer: 'c', edition: 'e', expires_at: 'x', issued_at: 'y', license_key: 'z' }));
    assert.ok(E.canonicalOf(lic).indexOf('"signature"') === -1, 'signature 本身不得参与签名内容');
  });

  console.log('【5】V3 商业授权（买断/订阅/试用/绑定/限额）');
  await t('⑪ 买断 perpetual：expires_at 不参与降级 + 维保资格 upgrade_allowed', () => {
    // 买断永久：expires_at=9999-12-31；维保期内 → upgrade_allowed=true
    const perp = writeLicense(signLicense({ customer: '买断客户', edition: 'enterprise', license_type: 'perpetual', expires_at: '9999-12-31', issued_at: localDateStr(), maintenance_until: dateAfter(200), license_key: 'a1'.repeat(16) }));
    assert.strictEqual(perp.edition, 'enterprise');
    assert.strictEqual(perp.licensed, true);
    assert.strictEqual(perp.license_type, 'perpetual');
    assert.strictEqual(perp.upgrade_allowed, true, '维保期内应可升级');
    assert.strictEqual(perp.maintenance_until, dateAfter(200));
    // 维保过期 → 仍 licensed、不降级，仅 upgrade_allowed=false
    const perpOld = writeLicense(signLicense({ customer: '维保过期客户', edition: 'enterprise', license_type: 'perpetual', expires_at: '9999-12-31', issued_at: dateAfter(-800), maintenance_until: dateAfter(-500), license_key: 'a2'.repeat(16) }));
    assert.strictEqual(perpOld.edition, 'enterprise', '买断维保过期不影响使用（永久可用）');
    assert.strictEqual(perpOld.licensed, true);
    assert.strictEqual(perpOld.upgrade_allowed, false, '维保外版本不允许升级新版本');
    // 历史 v1 License（无 license_type）按 subscription 语义——已有用例②~④覆盖
  });
  await t('⑫ 试用 trial：同订阅到期语义 + trial 标记', () => {
    const tr = writeLicense(signLicense({ customer: '试用客户', edition: 'professional', license_type: 'trial', expires_at: dateAfter(20), issued_at: localDateStr(), license_key: 'a3'.repeat(16) }));
    assert.strictEqual(tr.license_type, 'trial');
    assert.strictEqual(tr.edition, 'professional');
    assert.strictEqual(tr.grace, false);
  });
  await t('⑬ 部署绑定：host 匹配通过 / 不匹配 badbind 降级 / 子域命中域名绑定', () => {
    const os = require('os');
    const host = os.hostname().toLowerCase();
    const ok1 = writeLicense(signLicense({ customer: '绑定客户', edition: 'professional', expires_at: dateAfter(100), issued_at: localDateStr(), license_key: 'a4'.repeat(16), bind: [`host:${host}`] }));
    assert.strictEqual(ok1.licensed, true, '本机 hostname 绑定应通过');
    assert.strictEqual(ok1.bind_matched, 'host:' + host);
    const bad = writeLicense(signLicense({ customer: '串货客户', edition: 'professional', expires_at: dateAfter(100), issued_at: localDateStr(), license_key: 'a5'.repeat(16), bind: ['host:definitely-not-this-host-xyz'] }));
    assert.strictEqual(bad.edition, 'community', '绑定不匹配应降级');
    assert.strictEqual(bad.reason, 'badbind');
    // 域名未配置时 domain 绑定项跳过（fail-open 不锁死）
    const noDomain = writeLicense(signLicense({ customer: '未配域名客户', edition: 'professional', expires_at: dateAfter(100), issued_at: localDateStr(), license_key: 'a6'.repeat(16), bind: ['domain:customer.example.com'] }));
    assert.strictEqual(noDomain.licensed, true, '域名未配置时 domain 绑定应跳过而非锁死');
    assert.ok(Array.isArray(noDomain.bind_skipped) && noDomain.bind_skipped.length === 1, '应记录跳过的绑定项');
  });
  await t('⑭ limits 限额字段透传 + 加固对象 canonical（键序无关）', () => {
    // 故意以非字母序构造 limits，验签端 stable 序列化应仍通过
    const lim = writeLicense(signLicense({ customer: '限额客户', edition: 'professional', expires_at: dateAfter(100), issued_at: localDateStr(), license_key: 'a7'.repeat(16), limits: { max_users: 500, max_tenants: 5 } }));
    assert.strictEqual(lim.licensed, true, 'limits 参与签名且验签通过');
    assert.deepStrictEqual(lim.limits, { max_tenants: 5, max_users: 500 });
    // 篡改 limits 值 → 验签失败（防绕过限额）
    const tampered = { ...signLicense({ customer: '限额客户2', edition: 'professional', expires_at: dateAfter(100), issued_at: localDateStr(), license_key: 'a8'.repeat(16), limits: { max_users: 500 } }) };
    tampered.limits = { max_users: 999999 };
    const cur = writeLicense(tampered);
    assert.strictEqual(cur.edition, 'community', '篡改限额应验签失败降级');
    assert.strictEqual(cur.reason, 'badsig');
  });

  // 清理临时库（与 smoke.js 同款临时目录约定）
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { }

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
})();
