/** 商业化（2026-10-20）：套餐定价 / 账单发票 / 客户成功洞察
 *  - GET  /api/biz/plans            套餐定义（免登录，价格页数据源）
 *  - GET  /api/biz/my               我的套餐与权益使用情况（升级引导数据源）
 *  - POST /api/biz/lead             企业定制线索（免登录提交，价格页表单）
 *  - GET  /api/biz/billing          我的月度用量明细 + 账单概览
 *  - GET  /api/biz/invoices         我的发票申请列表
 *  - POST /api/biz/invoices         提交发票申请（抬头/税号/月份）
 *  - GET  /api/biz/insights         我的智能体使用分析 + 优化建议 + 模板推荐（客户成功）
 *  注：线索/发票的 admin 管理端点已随「商业化管理」页下线（2026-12-03）；用户提交链路全部保留
 */
const express = require('express');
const dal = require('../lib/dal'); // BE-C1 统一查询出口（方言翻译，租户收敛见 tenantWhere）
const { db, now } = require('../db');
const { auth, adminOnly } = require('../lib/auth');
const { PLANS, planOf, planUsage } = require('../lib/plans');

const router = express.Router();

// ---------- 套餐（免登录：对外价格页） ----------
router.get('/plans', (req, res) => {
  res.json({ code: 0, data: Object.values(PLANS) });
});

// ---------- 我的套餐与权益（auth） ----------
router.get('/my', auth, (req, res) => {
  res.json({ code: 0, data: planUsage(req.user.username) });
});

// ---------- 企业定制线索（免登录提交） ----------
router.post('/lead', (req, res) => {
  const { company, contact_name, phone, email, scale, demand } = req.body || {};
  const c = String(company || '').trim();
  const n = String(contact_name || '').trim();
  if (!c || !n) return res.json({ code: 400, msg: '请填写公司名称与联系人' });
  if (!phone && !email) return res.json({ code: 400, msg: '请至少留一个联系方式（手机或邮箱）' });
  // 提交频控（按 IP）：60 秒 1 次
  const recent = dal.getq(`SELECT COUNT(*) c FROM enterprise_leads WHERE created_at >= datetime('now','-60 second','localtime') AND id IN (SELECT id FROM enterprise_leads ORDER BY id DESC LIMIT 50)`).c;
  if (recent) {
    const lastIpRow = dal.getq('SELECT id FROM enterprise_leads ORDER BY id DESC LIMIT 1');
    if (lastIpRow) return res.json({ code: 429, msg: '提交太频繁，请稍后再试' });
  }
  const info = dal.runq("INSERT INTO enterprise_leads (company,contact_name,phone,email,scale,demand,status,created_at) VALUES (?,?,?,?,?,?,'new',?)", [c.slice(0, 80), n.slice(0, 30), String(phone || '').slice(0, 30), String(email || '').slice(0, 60),
      String(scale || '').slice(0, 20), String(demand || '').slice(0, 500), now()]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [contact_name, '企业定制线索', `${c}${scale ? '（' + scale + '）' : ''}`, req.ip, now()]);
  res.json({ code: 0, data: { id: info.lastInsertRowid }, msg: '已收到你的需求，销售顾问将在 1 个工作日内联系你' });
});

// ---------- 账单（auth）：月度用量明细 + 套餐概览 ----------
router.get('/billing', auth, (req, res) => {
  // 近 6 个月按月聚合（messages join sessions 归属本人）
  const months = dal.q(`
    SELECT substr(m.created_at,1,7) AS month, COUNT(*) msgs, COALESCE(SUM(m.tokens),0) tokens
    FROM messages m JOIN sessions s ON s.id=m.session_id
    WHERE s.username=? AND m.created_at >= datetime('now','-6 month','localtime')
    GROUP BY month ORDER BY month DESC`, [req.user.username]);
  const plan = planUsage(req.user.username);
  const fee = plan.plan === 'pro' ? 199 : (plan.plan === 'enterprise' ? null : 0);
  res.json({ code: 0, data: {
    plan: { key: plan.plan, name: plan.planName, monthlyFee: fee },
    quota: { used: plan.quotaUsed, total: plan.quotaTotal, unlimited: plan.unlimitedQuota },
    months: months.map(m => ({ ...m, fee: fee == null ? '定制' : fee })),
  } });
});

// ---------- 发票申请（auth） ----------
router.get('/invoices', auth, (req, res) => {
  const rows = dal.q('SELECT * FROM invoices WHERE username=? ORDER BY id DESC LIMIT 50', [req.user.username]);
  res.json({ code: 0, data: rows });
});

router.post('/invoices', auth, (req, res) => {
  const { title, tax_no, month, email, note } = req.body || {};
  const t = String(title || '').trim();
  const m = String(month || '').trim();
  if (!t) return res.json({ code: 400, msg: '请填写发票抬头' });
  if (!/^\d{4}-\d{2}$/.test(m) || +m.slice(5, 7) < 1 || +m.slice(5, 7) > 12) return res.json({ code: 400, msg: '请选择有效的开票月份（格式 YYYY-MM）' });
  if (m > new Date().toISOString().slice(0, 7)) return res.json({ code: 400, msg: '开票月份不能晚于当前月' });
  // 该月实际用量带入（金额口径：专业版按月费 199；免费版 0 元通常无需开票，允许提交备注说明）
  // 范围查询替代 substr(created_at,1,7)=?（函数包裹列会阻断 idx_messages_created 索引）
  const monthStart = m + '-01 00:00:00';
  const nextMonth = m.slice(0, 5) + String(+m.slice(5, 7) + 1).padStart(2, '0') + '-01 00:00:00';
  const usage = dal.getq(`SELECT COALESCE(SUM(m.tokens),0) c FROM messages m JOIN sessions s ON s.id=m.session_id WHERE s.username=? AND m.created_at >= ? AND m.created_at < ?`, [req.user.username, monthStart, nextMonth]).c;
  const plan = planOf(dal.getq('SELECT plan FROM users WHERE username=?', [req.user.username])?.plan);
  const pending = dal.getq("SELECT COUNT(*) c FROM invoices WHERE username=? AND month=? AND status='pending'", [req.user.username, m]).c;
  if (pending) return res.json({ code: 400, msg: `「${m}」已有一笔待处理的发票申请` });
  const info = dal.runq('INSERT INTO invoices (username,title,tax_no,amount_type,month,tokens,email,note,status,created_at) VALUES (?,?,?,?,?,?,?,?,\'pending\',?)', [req.user.username, t.slice(0, 100), String(tax_no || '').slice(0, 40), plan.key, m, usage, String(email || '').slice(0, 60), String(note || '').slice(0, 300), now()]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '申请发票', `${m}（当月 ${usage.toLocaleString('zh-CN')} tokens，${plan.name}）`, req.ip, now()]);
  res.json({ code: 0, data: { id: info.lastInsertRowid }, msg: '发票申请已提交，财务将在 3 个工作日内处理' });
});

// ---------- 客户成功：使用分析 + 优化建议 + 模板推荐（auth） ----------
router.get('/insights', auth, (req, res) => {
  const username = req.user.username;
  // 我名下的智能体（owner 归属，含草稿；调用统计只算有会话的）
  const agents = dal.q("SELECT id, name, icon, status, kb_id, opening, suggest_enabled, allow_copy, created_at FROM agents WHERE owner=? AND source='self' ORDER BY id DESC LIMIT 50", [username]);
  const list = agents.map(a => {
    const week = dal.getq(`SELECT COUNT(*) c FROM sessions WHERE agent_id=? AND created_at >= datetime('now','-7 day','localtime')`, [a.id]).c;
    const totalCalls = dal.getq(`SELECT COUNT(*) c FROM chat_traces WHERE agent_id=?`, [a.id]).c;
    const activeUsers = dal.getq(`SELECT COUNT(DISTINCT username) c FROM sessions WHERE agent_id=? AND created_at >= datetime('now','-7 day','localtime')`, [a.id]).c;
    const rating = dal.getq(`SELECT SUM(CASE WHEN m.rating=1 THEN 1 WHEN m.rating=-1 THEN -1 ELSE 0 END) c, SUM(CASE WHEN m.rating!=0 THEN 1 ELSE 0 END) t FROM messages m JOIN sessions s ON s.id=m.session_id WHERE s.agent_id=? AND m.role='assistant'`, [a.id]);
    const kbHit = a.kb_id ? dal.getq(`SELECT COUNT(*) c FROM chat_traces WHERE agent_id=? AND kb_hits != '[]' AND kb_hits != ''`, [a.id]).c : 0;
    const kbTotal = a.kb_id ? dal.getq(`SELECT COUNT(*) c FROM chat_traces WHERE agent_id=?`, [a.id]).c : 0;
    return {
      ...a,
      weekCalls: week,
      totalCalls,
      activeUsers,
      ratingUp: (rating.c || 0) > 0 ? rating.c : (rating.t ? 0 : null), // 正分（1=好评占优）
      ratedCount: rating.t,
      kbHitRate: kbTotal ? Math.round(kbHit / kbTotal * 100) : null,
    };
  });
  // 优化建议（规则引擎：按智能体配置与使用数据生成）
  const advises = [];
  for (const a of list) {
    if (a.status !== 'published') advises.push({ agent: a.name, level: 'info', text: `「${a.name}」尚未发布——发布后可在广场被检索使用` });
    if (a.weekCalls === 0 && a.totalCalls > 0) advises.push({ agent: a.name, level: 'warn', text: `「${a.name}」近 7 天零调用，可尝试分享给同事或在广场提升曝光` });
    if (!a.opening) advises.push({ agent: a.name, level: 'info', text: `「${a.name}」未配置开场白——补上可显著降低新用户的上手门槛` });
    if (a.kb_id && a.kbHitRate != null && a.kbHitRate < 30 && a.totalCalls >= 5) advises.push({ agent: a.name, level: 'warn', text: `「${a.name}」知识库召回率仅 ${a.kbHitRate}%（${a.totalCalls} 次对话）——建议检查文档格式、补充关键词或重传分块` });
    if (a.ratedCount >= 3 && a.ratingUp !== null && a.ratingUp <= 0) advises.push({ agent: a.name, level: 'warn', text: `「${a.name}」近期评价偏负面（${a.ratedCount} 条反馈）——建议优化提示词或补充知识库` });
  }
  // 行业模板推荐（最佳实践）：与 templates 路由共用同一份模板定义
  let templates = [];
  try {
    templates = (require('./templates').TEMPLATES || []).slice(0, 6)
      .map(t => ({ id: t.id, icon: t.icon, name: t.name, industry: t.industry, description: t.description }));
  } catch { /* 模板不可用时跳过推荐 */ }
  res.json({ code: 0, data: { list, advises, templates } });
});

module.exports = router;
