/** 事件中心（P1 2026-12-09 对标 KYMO 补齐）
 *  事件定义 CRUD + 出站 Webhook 投递记录 + 手动触发测试
 *  触发源：审计操作（op_logs）——匹配 action + detail 关键词后投递 webhook
 */
const express = require('express');
const dal = require('../lib/dal');
const { db, now } = require('../db');
const { auth, adminOnly } = require('../lib/auth');

const router = express.Router();
router.use(auth, adminOnly);

// 事件定义列表
router.get('/', (req, res) => {
  const rows = dal.q('SELECT e.*, (SELECT COUNT(*) FROM event_deliveries d WHERE d.event_id=e.id) AS delivery_count FROM event_hub e ORDER BY e.id DESC');
  res.json({ code: 0, data: rows });
});

// 新增事件定义
router.post('/', (req, res) => {
  const { name, event_type, trigger_source, match_action, match_detail_keyword, webhook_url, enabled } = req.body || {};
  if (!name || !String(name).trim()) return res.json({ code: 400, msg: '事件名称必填' });
  if (!webhook_url || !/^https?:\/\//.test(String(webhook_url))) return res.json({ code: 400, msg: 'Webhook URL 必须以 http:// 或 https:// 开头' });
  dal.runq('INSERT INTO event_hub (name,event_type,trigger_source,match_action,match_detail_keyword,webhook_url,enabled,created_at) VALUES (?,?,?,?,?,?,?,?)',
    [String(name).trim().slice(0, 50), String(event_type || 'custom').slice(0, 30), String(trigger_source || 'audit').slice(0, 20),
     String(match_action || '').slice(0, 50), String(match_detail_keyword || '').slice(0, 100), String(webhook_url).slice(0, 500), enabled === false ? 0 : 1, now()]);
  res.json({ code: 0, msg: '事件已创建' });
});

// 编辑事件定义
router.put('/:id', (req, res) => {
  const row = dal.getq('SELECT * FROM event_hub WHERE id=?', [req.params.id]);
  if (!row) return res.json({ code: 404, msg: '事件不存在' });
  const { name, event_type, trigger_source, match_action, match_detail_keyword, webhook_url, enabled } = req.body || {};
  dal.runq('UPDATE event_hub SET name=?,event_type=?,trigger_source=?,match_action=?,match_detail_keyword=?,webhook_url=?,enabled=? WHERE id=?',
    [String(name || row.name).slice(0, 50), String(event_type || row.event_type).slice(0, 30),
     String(trigger_source || row.trigger_source).slice(0, 20), String(match_action || row.match_action).slice(0, 50),
     String(match_detail_keyword || row.match_detail_keyword).slice(0, 100), String(webhook_url || row.webhook_url).slice(0, 500),
     enabled === false ? 0 : (enabled === true ? 1 : row.enabled), req.params.id]);
  res.json({ code: 0, msg: '已保存' });
});

// 删除事件定义
router.delete('/:id', (req, res) => {
  dal.runq('DELETE FROM event_deliveries WHERE event_id=?', [req.params.id]);
  dal.runq('DELETE FROM event_hub WHERE id=?', [req.params.id]);
  res.json({ code: 0, msg: '已删除' });
});

// 投递记录
router.get('/:id/deliveries', (req, res) => {
  const rows = dal.q('SELECT * FROM event_deliveries WHERE event_id=? ORDER BY id DESC LIMIT 50', [req.params.id]);
  res.json({ code: 0, data: rows });
});

// 手动触发测试（验证 webhook 可达性）
router.post('/:id/test', async (req, res) => {
  const ev = dal.getq('SELECT * FROM event_hub WHERE id=?', [req.params.id]);
  if (!ev) return res.json({ code: 404, msg: '事件不存在' });
  if (!ev.enabled) return res.json({ code: 400, msg: '事件已停用' });
  const payload = JSON.stringify({ event: ev.name, type: ev.event_type, time: now(), source: 'manual_test' });
  try {
    const r = await fetch(ev.webhook_url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: AbortSignal.timeout(8000) });
    const body = await r.text().catch(() => '');
    dal.runq('INSERT INTO event_deliveries (event_id,event_name,payload,status,response_code,response_body,created_at) VALUES (?,?,?,?,?,?,?)',
      [ev.id, ev.name, payload, r.ok ? 'success' : 'failed', r.status, body.slice(0, 500), now()]);
    res.json({ code: 0, msg: `测试投递完成（HTTP ${r.status}）` });
  } catch (e) {
    dal.runq('INSERT INTO event_deliveries (event_id,event_name,payload,status,response_code,response_body,created_at) VALUES (?,?,?,?,?,?,?)',
      [ev.id, ev.name, payload, 'failed', 0, String(e.message).slice(0, 500), now()]);
    res.json({ code: 0, msg: `测试投递失败：${e.message}` });
  }
});

module.exports = router;
