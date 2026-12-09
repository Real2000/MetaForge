/** 模型接入：供应商 CRUD / 模型管理 / 设默认 / 同步模型 / 连通测试 / 健康面板（P4：全量模型+类型体系） */
const express = require('express');
const dal = require('../lib/dal'); // BE-C1 统一查询出口（方言翻译，租户收敛见 tenantWhere）
const { db, now } = require('../db');
const { auth, adminOnly } = require('../lib/auth');
const circuit = require('../lib/circuit');
const { classifyModel } = require('../lib/model-types');
const { encrypt, decrypt } = require('../lib/crypto-util');
const { assertPublicHttpUrl } = require('../lib/ssrf-guard'); // SEC-05：供应商 URL 的 SSRF 校验
const { scopeTenant, mgmtScope, canManageRow } = require('../lib/tenant'); // MT-12：租户覆盖层

const router = express.Router();
router.use(auth, adminOnly);

function parseTypes(str) {
  try { return JSON.parse(str || '{}') || {}; } catch { return {}; }
}
/** 按模型类型补全 model_types 映射（缺失项自动分类） */
function ensureTypes(ms, typesObj) {
  const out = { ...typesObj };
  (ms || []).forEach(m => { if (!out[m]) out[m] = classifyModel(m); });
  return out;
}

/** U1-6：解析/校验请求体里的 model_price（对象或 JSON 字符串）。返回规范化 JSON 字符串；非法返回 null */
function parsePriceBody(v) {
  let obj = v;
  if (typeof v === 'string') { try { obj = JSON.parse(v); } catch { return null; } }
  if (v === undefined || v === null) return null;
  if (typeof obj !== 'object' || Array.isArray(obj)) return null;
  const out = {};
  for (const [m, p] of Object.entries(obj)) {
    const input = Number(p && p.input), output = Number(p && p.output);
    if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) return null; // 单价非法即整体拒绝（负价会污染报表）
    out[m] = { input, output };
  }
  return JSON.stringify(out);
}

/** P5.30 安全止血：API Key 脱敏展示（保留前 3 后 4）——此前 GET /api/providers 把完整 Key 明文回传浏览器，
 *  XSS 或浏览器缓存泄露即丢全网关 Key。编辑语义改为「留空不修改」（前端 models.js 同步适配，PUT 侧另有掩码防御） */
function maskKey(key) {
  const k = String(key || '');
  if (!k) return '';
  if (k.length <= 8) return '****';
  return k.slice(0, 3) + '****' + k.slice(-4);
}

router.get('/', (req, res) => {
  // MT-12：可见性——单租户/平台超管未指定 → 全部；否则「平台全局基线(0) ∪ 当前租户层」
  const visTid = (req.tenant && req.tenant.single) ? null : scopeTenant(req);
  const raw = visTid == null
    ? dal.q('SELECT * FROM providers ORDER BY tenant_id, id')
    : dal.q('SELECT * FROM providers WHERE tenant_id=0 OR tenant_id=? ORDER BY is_default DESC, id', [visTid]);
  const rows = raw.map(p => {
    const plain = decrypt(p.api_key);
    return { ...p, api_key: maskKey(plain), model_types: parseTypes(p.model_types) };
  });
  res.json({ code: 0, data: rows });
});

// 健康面板（2026-10-20 P1）：最近调用状态 + 熔断中的模型（管理页指示灯数据源）
router.get('/health', (req, res) => {
  res.json({ code: 0, data: circuit.healthReport() });
});

router.post('/', async (req, res) => {
  const { name, base_url, api_key, models, remark, model_price } = req.body || {};
  if (!name?.trim()) return res.json({ code: 400, msg: '供应商名称不能为空' });
  // SEC-05：SSRF 校验（拒绝私网/环回/云元数据地址，除非管理员 AGENT_FETCH_ALLOW_PRIVATE=1）
  if (base_url && String(base_url).trim()) { try { await assertPublicHttpUrl(String(base_url).trim()); } catch (e) { return res.json({ code: 400, msg: e.message }); } }
  const ms = typeof models === 'string' ? models.split(/[,，\s]+/).filter(Boolean) : (models || []);
  const configured = 1;
  const priceJson = parsePriceBody(model_price);
  if (model_price !== undefined && priceJson === null) return res.json({ code: 400, msg: '模型单价格式不正确（应为 {"模型名":{"input":x,"output":y}}，元/千Token，非负）' });
  const encryptedKey = api_key ? encrypt(api_key) : '';
  const tenantScope = mgmtScope(req); // MT-12：租户管理员写入本租户层；平台超管/单租户→平台全局(0)
  const info = dal.runq(`INSERT INTO providers (name,base_url,api_key,models,configured,is_default,remark,model_price,tenant_id,created_at) VALUES (?,?,?,?,?,0,?,?,?,datetime('now','localtime'))`, [name.trim(), base_url || '', encryptedKey, JSON.stringify(ms), configured, remark || '', priceJson || '{}', tenantScope]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '新增模型供应商', `${name.trim()}（租户层 ${tenantScope}）`, req.ip, now()]);
  res.json({ code: 0, data: { id: info.lastInsertRowid } });
});

router.put('/:id', async (req, res) => {
  const old = dal.getq('SELECT * FROM providers WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '供应商不存在' });
  if (!canManageRow(req, old.tenant_id)) return res.status(403).json({ code: 403, msg: '无权修改其他租户的供应商' }); // MT-12
  const { name, base_url, api_key, models, remark, auth_type, auth_config, status, status_msg, model_price } = req.body || {};
  // SEC-05：SSRF 校验（改地址同样拦截）
  if (base_url && String(base_url).trim()) { try { await assertPublicHttpUrl(String(base_url).trim()); } catch (e) { return res.json({ code: 400, msg: e.message }); } }
  let ms;
  if (Array.isArray(models)) ms = models;
  else if (typeof models === 'string' && models) ms = models.split(/[,，\s]+/).filter(Boolean);
  else ms = JSON.parse(old.models || '[]');
  // P5.30 安全止血：api_key 为空或含掩码一律视为「不修改」
  const keyIn = typeof api_key === 'string' ? api_key.trim() : '';
  const nextKey = keyIn && !keyIn.includes('****') ? encrypt(keyIn) : old.api_key;
  const configured = base_url && nextKey ? 1 : old.configured;
  const nextAuthType = auth_type || old.auth_type || 'bearer';
  const nextAuthConfig = auth_config !== undefined ? (typeof auth_config === 'string' ? auth_config : JSON.stringify(auth_config)) : (old.auth_config || '{}');
  // U1-6：model_price 未传保持原值；传入必须合法（非法拒绝保存，负价会污染成本报表）
  const priceJson = parsePriceBody(model_price);
  if (model_price !== undefined && priceJson === null) return res.json({ code: 400, msg: '模型单价格式不正确（应为 {"模型名":{"input":x,"output":y}}，元/千Token，非负）' });
  const nextPrice = model_price !== undefined ? priceJson : (old.model_price || '{}');
  dal.runq('UPDATE providers SET name=?,base_url=?,api_key=?,models=?,configured=?,remark=?,auth_type=?,auth_config=?,status=?,status_msg=?,model_price=? WHERE id=?', [name || old.name, base_url ?? old.base_url, nextKey, JSON.stringify(ms), configured, remark ?? old.remark,
      nextAuthType, nextAuthConfig, status !== undefined ? status : (old.status ?? 1), status_msg ?? old.status_msg ?? '', nextPrice, old.id]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '配置模型供应商', name || old.name, req.ip, now()]);
  res.json({ code: 0, msg: '已保存' });
});

router.delete('/:id', (req, res) => {
  const old = dal.getq('SELECT * FROM providers WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '供应商不存在' });
  if (!canManageRow(req, old.tenant_id)) return res.status(403).json({ code: 403, msg: '无权删除其他租户的供应商' }); // MT-12
  if (old?.is_default) return res.json({ code: 400, msg: '默认供应商不可删除，请先切换默认' });
  dal.runq('DELETE FROM providers WHERE id=?', [req.params.id]);
  res.json({ code: 0, msg: '已删除' });
});

router.post('/:id/default', (req, res) => {
  const old = dal.getq('SELECT * FROM providers WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '供应商不存在' });
  if (!canManageRow(req, old.tenant_id)) return res.status(403).json({ code: 403, msg: '无权设置其他租户的供应商' }); // MT-12
  // 仅清空同租户层的默认（MT-12：各租户可有各自默认，互不干扰）
  dal.runq('UPDATE providers SET is_default=0 WHERE tenant_id=?', [Number(old.tenant_id) || 0]);
  dal.runq('UPDATE providers SET is_default=1 WHERE id=?', [old.id]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '设置默认供应商', old.name, req.ip, now()]);
  res.json({ code: 0, msg: `已将「${old.name}」设为默认` });
});

/** 用供应商 Key 真实调用一次对应类型接口（P4：按类型选端点——chat→/chat/completions、image→/images/generations、
 *  video→/videos/generations、tts→/audio/speech、embedding→/embeddings），验证模型可调用。
 *  返回 { ok, msg }；/models 列表接口能通不代表有调用权限，403 等问题只有真实调用才暴露 */
async function verifyModelByType(base_url, api_key, model, type = 'chat') {
  const base = base_url.replace(/\/+$/, '');
  let url, body;
  if (type === 'image') { url = base + '/images/generations'; body = { model, prompt: 'ping', size: '720x1280', n: 1 }; }
  else if (type === 'video') { url = base + '/videos/generations'; body = { model, prompt: 'ping', duration: 10, aspect_ratio: '16:9' }; }
  else if (type === 'tts') { url = base + '/audio/speech'; body = { model, input: 'ping' }; }
  else if (type === 'embedding') { url = base + '/embeddings'; body = { model, input: 'ping' }; }
  else { url = base + '/chat/completions'; body = { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 4 }; }
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(api_key ? { Authorization: 'Bearer ' + api_key } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    if (r.ok) return { ok: true, msg: '调用成功' };
    // 兼容两种错误格式：{"error":"文本"}（TG 网关）与 {"error":{"message":"..."}}（OpenAI 标准）
    let detail = '';
    try {
      const j = await r.json();
      detail = typeof j.error === 'string' ? j.error : (j.error?.message || j.message || '');
    } catch { }
    return { ok: false, msg: `HTTP ${r.status}${detail ? '：' + detail : ''}` };
  } catch (e) {
    return { ok: false, msg: '无法连接：' + e.message };
  }
}

// 添加模型：按类型真实调用校验（防把无权限/不存在的模型加入清单），通过才入库并标注类型
router.post('/:id/models', async (req, res) => {
  const old = dal.getq('SELECT * FROM providers WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '供应商不存在' });
  if (!canManageRow(req, old.tenant_id)) return res.status(403).json({ code: 403, msg: '无权修改其他租户的供应商' }); // MT-12
  const m = ((req.body || {}).model || '').trim();
  if (!m) return res.json({ code: 400, msg: '模型名不能为空' });
  if (!old.base_url) return res.json({ code: 400, msg: '供应商未配置服务地址，请先在「配置」中填写' });
  const type = ['chat', 'image', 'video', 'tts', 'embedding'].includes((req.body || {}).type) ? (req.body || {}).type : classifyModel(m);
  const ms = JSON.parse(old.models || '[]');
  if (ms.includes(m)) return res.json({ code: 400, msg: '模型已存在' });
  // 按类型真实连通性校验（列表能通 ≠ 有调用权限，如 TG 网关「仅限自有算力模型」403）
  const v = await verifyModelByType(old.base_url, decrypt(old.api_key), m, type);
  if (!v.ok) {
    return res.json({ code: 400, msg: `校验未通过，未添加：${v.msg}。请确认模型标识正确且当前 API Key 有调用权限（网关类供应商通常仅开放自有算力模型）` });
  }
  ms.push(m);
  const types = ensureTypes(ms, parseTypes(old.model_types));
  types[m] = type;
  dal.runq('UPDATE providers SET models=?,model_types=? WHERE id=?', [JSON.stringify(ms), JSON.stringify(types), old.id]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '添加模型', `${old.name} → ${m}（类型 ${type}，真实调用校验通过）`, req.ip, now()]);
  res.json({ code: 0, msg: `校验通过，已添加 ${type === 'chat' ? '对话' : type === 'image' ? '生图' : type === 'video' ? '视频' : type === 'tts' ? '语音' : '嵌入'}模型 ${m}` });
});

router.delete('/:id/models/:model', (req, res) => {
  const old = dal.getq('SELECT * FROM providers WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '供应商不存在' });
  if (!canManageRow(req, old.tenant_id)) return res.status(403).json({ code: 403, msg: '无权修改其他租户的供应商' }); // MT-12
  const ms = JSON.parse(old.models || '[]').filter(m => m !== req.params.model);
  dal.runq('UPDATE providers SET models=? WHERE id=?', [JSON.stringify(ms), old.id]);
  res.json({ code: 0, msg: '已移除模型' });
});

// 同步模型：调用 {base_url}/models（OpenAI 兼容）拉取**全量**模型（P4：不再过滤非文本，
// 生图/视频/语音等全部入清单并自动分类，前台四模式按类型分别使用）
router.post('/:id/sync', async (req, res) => {
  const old = dal.getq('SELECT * FROM providers WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '供应商不存在' });
  if (!canManageRow(req, old.tenant_id)) return res.status(403).json({ code: 403, msg: '无权修改其他租户的供应商' }); // MT-12
  const plainKey = decrypt(old.api_key);
  if (!old.base_url || !plainKey) return res.json({ code: 400, msg: '请先填写服务地址与 API Key' });
  try {
    const url = old.base_url.replace(/\/+$/, '') + '/models';
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + plainKey }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const all = (j.data || []).map(x => x.id).filter(Boolean).slice(0, 60);
    if (!all.length) throw new Error('未同步到任何模型');
    const types = {};
    all.forEach(m => { types[m] = classifyModel(m); });
    dal.runq('UPDATE providers SET models=?,model_types=?,configured=1 WHERE id=?', [JSON.stringify(all), JSON.stringify(types), old.id]);
    dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '同步模型', `${old.name}（${all.length} 个，含生图/视频/语音等全类型）`, req.ip, now()]);
    res.json({ code: 0, data: { count: all.length } });
  } catch (e) {
    res.json({ code: 400, msg: '同步失败：' + e.message + '（可改用手动添加模型）' });
  }
});

// 连通测试：两级——① /models 列表（网络与鉴权）② 清单第一个模型真实调用（调用权限）。
// 仅测列表会漏掉「列表能拉到但无权调用」的情况（如网关 403 仅限自有算力模型）
router.post('/:id/test', async (req, res) => {
  const old = dal.getq('SELECT * FROM providers WHERE id=?', [req.params.id]);
  if (!old) return res.json({ code: 404, msg: '供应商不存在' });
  if (!canManageRow(req, old.tenant_id)) return res.status(403).json({ code: 403, msg: '无权访问其他租户的供应商' }); // MT-12
  if (!old.base_url) return res.json({ code: 400, msg: '未配置服务地址' });
  const plainKey = decrypt(old.api_key);
  try {
    const url = old.base_url.replace(/\/+$/, '') + '/models';
    const r = await fetch(url, { headers: plainKey ? { Authorization: 'Bearer ' + plainKey } : {}, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return res.json({ code: 0, data: { ok: false, status: r.status, msg: `❌ 列表接口返回 ${r.status}（检查地址与 API Key）` } });
    const ms = JSON.parse(old.models || '[]');
    if (!ms.length) return res.json({ code: 0, data: { ok: true, status: r.status, msg: '✅ 网关连通（尚未接入模型，请先添加或同步模型）' } });
    // 对清单第一个模型按类型做真实调用，验证调用权限
    const types = parseTypes(old.model_types);
    const v = await verifyModelByType(old.base_url, plainKey, ms[0], types[ms[0]] || classifyModel(ms[0]));
    res.json({
      code: 0,
      data: { ok: v.ok, status: r.status, msg: v.ok ? `✅ 网关连通，模型 ${ms[0]} 可正常调用` : `⚠️ 网关连通，但模型 ${ms[0]} 调用失败：${v.msg}（建议移除该模型或更换 Key）` },
    });
  } catch (e) {
    res.json({ code: 0, data: { ok: false, status: 0, msg: '❌ 无法连接：' + e.message } });
  }
});

module.exports = router;
module.exports.verifyModelByType = verifyModelByType; // 导出供冒烟测试校验端点映射

/* ==================== P2-9 模型能力注册表 ==================== */

// 注册模型能力
router.post('/capabilities', adminOnly, (req, res) => {
  const { model_name, provider_name, capability, priority, enabled } = req.body || {};
  if (!model_name || !capability) return res.json({ code: 400, msg: '请提供 model_name 和 capability' });
  const allowed = ['text', 'vision', 'audio', 'embedding', 'rerank', 'image_gen', 'video_gen', 'tool_call', 'streaming'];
  if (!allowed.includes(capability)) return res.json({ code: 400, msg: `capability 必须为以下之一：${allowed.join(', ')}` });
  try {
    // BE-C2（2026-11-23）：INSERT OR REPLACE → 标准 ON CONFLICT upsert（唯一索引 idx_mc_unique 三列为
    // 冲突目标；SQLite/kingbase 原生，dm 走登记替代。语义改善：id 稳定 + created_at 保留首建值）
    const info = dal.runq(`INSERT INTO model_capabilities (model_name,provider_name,capability,priority,enabled,created_at)
      VALUES (?,?,?,?,?,datetime('now','localtime'))
      ON CONFLICT(model_name, provider_name, capability) DO UPDATE SET priority=excluded.priority, enabled=excluded.enabled`,
      [model_name, provider_name || '', capability, priority || 0, enabled !== undefined ? (enabled ? 1 : 0) : 1]);
    res.json({ code: 0, data: { id: Number(info.lastInsertRowid) } });
  } catch (e) {
    res.json({ code: 500, msg: e.message });
  }
});

// 按模型名查询能力
router.get('/capabilities', (req, res) => {
  const { model_name, capability, provider_name } = req.query;
  let sql = 'SELECT * FROM model_capabilities WHERE 1=1';
  const args = [];
  if (model_name) { sql += ' AND model_name=?'; args.push(model_name); }
  if (capability) { sql += ' AND capability=?'; args.push(capability); }
  if (provider_name) { sql += ' AND provider_name=?'; args.push(provider_name); }
  sql += ' ORDER BY model_name, priority DESC';
  const rows = dal.q(sql, [...args]);
  res.json({ code: 0, data: rows });
});

// 按能力筛选可用模型（合并供应商的 model_types + model_capabilities 注册表）
router.get('/capabilities/filter', (req, res) => {
  const { capability } = req.query;
  if (!capability) return res.json({ code: 400, msg: '请指定 capability' });
  // 1. 从已配置供应商的 model_types 中提取（MT-12：仅平台基线 + 本租户可见层）
  const visTid = (req.tenant && req.tenant.single) ? null : scopeTenant(req);
  const ps = visTid == null
    ? dal.q("SELECT name, models FROM providers WHERE configured=1")
    : dal.q("SELECT name, models FROM providers WHERE configured=1 AND (tenant_id=0 OR tenant_id=?)", [visTid]);
  const fromType = [];
  for (const p of ps) {
    let mt = {};
    try { mt = JSON.parse(p.model_types || '{}'); } catch {}
    for (const [model, type] of Object.entries(mt)) {
      if (type === capability) fromType.push({ model, provider: p.name, source: 'model_types' });
    }
  }
  // 2. 从 model_capabilities 注册表中提取
  const regRows = dal.q('SELECT * FROM model_capabilities WHERE capability=? AND enabled=1', [capability]);
  const fromReg = regRows.map(r => ({ model: r.model_name, provider: r.provider_name || '*', source: 'registry' }));
  // 3. 合并去重
  const seen = new Set();
  const merged = [];
  for (const item of [...fromType, ...fromReg]) {
    const key = `${item.model}:${item.provider}`;
    if (!seen.has(key)) { seen.add(key); merged.push(item); }
  }
  res.json({ code: 0, data: merged });
});

// 删除能力注册
router.delete('/capabilities/:id', adminOnly, (req, res) => {
  dal.runq('DELETE FROM model_capabilities WHERE id=?', [req.params.id]);
  res.json({ code: 0 });
});

// ================== P2 模型多供应商路由（2026-12-09 对标 KYMO 补齐） ==================
// 模型 → 供应商路由映射表：特定模型可路由到指定供应商（而非全局默认）
router.get('/model-routes', adminOnly, (req, res) => {
  const rows = dal.q(`SELECT r.*, p.name AS provider_name FROM provider_model_routes r
    LEFT JOIN providers p ON p.id=r.provider_id ORDER BY r.id DESC`);
  res.json({ code: 0, data: rows });
});

router.post('/model-routes', adminOnly, (req, res) => {
  const { model_name, provider_id, model_type, enabled } = req.body || {};
  if (!model_name || !String(model_name).trim()) return res.json({ code: 400, msg: '模型名称必填' });
  if (!provider_id) return res.json({ code: 400, msg: '供应商 ID 必填' });
  const prov = dal.getq('SELECT id FROM providers WHERE id=?', [provider_id]);
  if (!prov) return res.json({ code: 400, msg: '供应商不存在' });
  dal.runq('INSERT INTO provider_model_routes (model_name,provider_id,model_type,enabled,created_at) VALUES (?,?,?,?,?)',
    [String(model_name).trim().slice(0, 100), provider_id, String(model_type || 'chat').slice(0, 20), enabled === false ? 0 : 1, now()]);
  res.json({ code: 0, msg: '路由已创建' });
});

router.put('/model-routes/:id', adminOnly, (req, res) => {
  const row = dal.getq('SELECT * FROM provider_model_routes WHERE id=?', [req.params.id]);
  if (!row) return res.json({ code: 404, msg: '路由不存在' });
  const { model_name, provider_id, model_type, enabled } = req.body || {};
  dal.runq('UPDATE provider_model_routes SET model_name=?,provider_id=?,model_type=?,enabled=? WHERE id=?',
    [String(model_name || row.model_name).slice(0, 100), provider_id || row.provider_id,
     String(model_type || row.model_type).slice(0, 20), enabled === false ? 0 : (enabled === true ? 1 : row.enabled), req.params.id]);
  res.json({ code: 0, msg: '已保存' });
});

router.delete('/model-routes/:id', adminOnly, (req, res) => {
  dal.runq('DELETE FROM provider_model_routes WHERE id=?', [req.params.id]);
  res.json({ code: 0, msg: '已删除' });
});
