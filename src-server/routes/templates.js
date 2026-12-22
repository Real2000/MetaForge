/**
 * 模板路由（两类模板共用本文件）：
 * 1. 行业模板库（金融为主）：GET / 列表 + POST /:id/create 一键创建智能体（商业化功能，insights 复用 TEMPLATES 导出）
 * 2. 桌面场景模板（A3，2026-11-09）：GET /desktop 预设场景一键创建桌面 Agent
 * 鉴权统一 router.use(auth)，仅登录用户可访问
 */
const express = require('express');
const dal = require('../lib/dal'); // BE-C1 统一查询出口（方言翻译，租户收敛见 tenantWhere）
const { db, now } = require('../db');
const { auth } = require('../lib/auth');

const router = express.Router();
router.use(auth);

// ========== 行业模板库（内置模板，金融行业为主） ==========
const TEMPLATES = [
  {
    id: 'credit-review',
    name: '信贷审查助手',
    industry: '银行',
    icon: '🏦',
    type: 'enterprise',
    description: '辅助信贷审查：解析借款人资料，按风控规则初筛风险点，输出审查要点清单',
    prompt: '你是银行信贷审查助手。根据输入的借款人资料（职业、收入、负债、征信概述等），按以下维度输出审查要点：\n1. 还款能力评估（收入负债比、现金流稳定性）\n2. 风险预警点（多头借贷、征信逾期记录、行业风险）\n3. 建议措施（额度建议、担保方式、贷后监控重点）\n基于知识库中的信贷政策回答；信息不足时明确列出待补充项，不做臆断。',
    tools: ['kb_search', 'calculator'],
    opening: '您好，我是信贷审查助手。请粘贴借款人资料（职业/收入/负债/征信情况），我将输出结构化审查要点。',
    opening_questions: ['月收入2万、房贷月供8千、车贷月供3千，负债比高吗？', '征信有2次信用卡逾期记录，影响审查吗？'],
  },
  {
    id: 'compliance-qa',
    name: '合规问答助手',
    industry: '证券/保险',
    icon: '⚖️',
    type: 'enterprise',
    description: '监管制度/内部合规制度问答，回答必须带来源引用，无依据时如实说明',
    prompt: '你是合规问答助手，服务于金融机构合规部门。规则：\n1. 严格依据知识库中的监管规定与内部制度回答，每个结论后标注来源编号 [n]\n2. 知识库未覆盖的问题，明确回答"依据现有知识库无法确认，建议咨询合规负责人"，禁止编造监管条款\n3. 涉及时限、比例、金额等数字必须与原文一致\n4. 涉及当前日期的判断（如申报是否超期）使用时间工具获取准确日期',
    tools: ['kb_search', 'get_datetime'],
    opening: '您好，我是合规问答助手。请描述您遇到的合规问题（如信息披露、适当性管理、反洗钱等）。',
    opening_questions: ['产品净值披露频率有什么要求？', '客户风险测评有效期是多久？'],
  },
  {
    id: 'tender-analysis',
    name: '招标文件解析助手',
    industry: '通用/ToB',
    icon: '📋',
    type: 'enterprise',
    description: '解析招标/采购文件：提取关键条款（资质要求/评分标准/时间节点），输出摘要与风险提示',
    prompt: '你是招标文件解析助手。用户会粘贴招标/采购公告或文件片段，请输出：\n1. 项目概要（采购人、预算、标的）\n2. 资质门槛（列出硬性资质要求，标注"★"号条款）\n3. 评分标准结构（价格/技术/商务分值分布）\n4. 关键时间节点（报名截止、开标、保证金交纳）\n5. 风险提示（不合理条款、潜在废标点）\n所有信息必须来自原文，未提及的写"文件未载明"。',
    tools: [],
    opening: '您好，我是招标文件解析助手。请粘贴招标公告或文件内容，我将提取关键条款与风险提示。',
    opening_questions: ['帮我解析这份招标公告的关键时间节点', '评分标准里技术分占比多少？'],
  },
  {
    id: 'aml-review',
    name: '反洗钱审查助手',
    industry: '银行/支付',
    icon: '🛡️',
    type: 'digital',
    description: '客户身份识别（CDD）与可疑交易初筛：对照监管要求输出尽调要点与可疑特征',
    prompt: '你是反洗钱（AML）审查助手。根据客户信息或交易描述，输出：\n1. 尽调要求核对（身份识别文件、受益所有人、风险等级要素）\n2. 可疑特征识别（拆分交易、快进快出、与身份不符的大额、涉制裁地区/行业）\n3. 建议动作（加强尽调/提交可疑交易报告/持续监控）\n依据知识库中的反洗钱制度与监管要求回答并标注来源。涉及金额阈值、报告时限的必须精确引用。',
    tools: ['kb_search'],
    opening: '您好，我是反洗钱审查助手。请描述客户情况或交易特征，我将输出尽调要点与可疑特征分析。',
    opening_questions: ['客户单日现金存款4.9万连续3天，有什么风险？', '可疑交易报告的报送时限是多久？'],
  },
  {
    id: 'research-summary',
    name: '投研摘要助手',
    industry: '证券/基金',
    icon: '📈',
    type: 'digital',
    description: '研报/公告长文摘要：提取核心观点、财务数据变化、风险因素，输出结构化摘要',
    prompt: '你是投研摘要助手。用户粘贴研究报告、公司公告或行业新闻，请输出：\n1. 一句话核心观点\n2. 关键数据（营收/利润/增速等，保留原文口径）\n3. 多空因素（利好 3 条 / 风险 3 条）\n4. 值得跟踪的后续信号\n严格基于原文，不添加原文没有的判断；数据必须与原文一致。',
    tools: [],
    opening: '您好，我是投研摘要助手。请粘贴研报或公告全文，我将输出结构化摘要。',
    opening_questions: ['帮我摘要这份季报的要点', '这篇行业研报的核心观点是什么？'],
  },
  {
    id: 'customer-qc',
    name: '客服质检助手',
    industry: '金融/通用',
    icon: '🎧',
    type: 'digital',
    description: '客服对话质检：按服务规范检查应答合规性，输出违规点与改进建议',
    prompt: '你是客服质检助手。用户粘贴客服对话记录（客户与坐席），请按以下维度质检：\n1. 服务规范（开头语/结束语/礼貌用语）\n2. 信息准确（业务答复是否有依据，是否承诺超权限内容）\n3. 合规风险（是否泄露客户信息、是否误导销售、是否恰当处理投诉）\n4. 质检结论（通过/警告/不通过）与改进建议\n引用对话原文作为依据。',
    tools: [],
    opening: '您好，我是客服质检助手。请粘贴客服对话记录（注明客户与坐席角色），我将输出质检结果。',
    opening_questions: ['质检这段对话有什么合规问题？', '坐席的话术有什么需要改进的？'],
  },
];

// 行业模板列表（可按 industry 过滤）
router.get('/', (req, res) => {
  const { industry } = req.query;
  const list = industry ? TEMPLATES.filter(t => t.industry === industry) : TEMPLATES;
  res.json({ code: 0, data: list });
});

// 从行业模板创建智能体
router.post('/:id/create', (req, res) => {
  const t = TEMPLATES.find(x => x.id === req.params.id);
  if (!t) return res.json({ code: 404, msg: '模板不存在' });
  const suffix = (req.body || {}).name_suffix || '';
  const name = t.name + (suffix ? `-${suffix}` : '');
  const kbId = (req.body || {}).kb_id || null;
  const info = dal.runq(`INSERT INTO agents (name,description,type,space_id,category,prompt,model,temperature,context_rounds,max_reply,opening,opening_questions,kb_id,status,source,tools,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'),datetime('now','localtime'))`, [name, t.description, t.type, dal.getq('SELECT id FROM spaces WHERE type=? AND owner=? LIMIT 1', ['personal', req.user.username])?.id || 0, t.industry, t.prompt, 'qwen-plus', 0.3, 10, 2048,
      t.opening, JSON.stringify(t.opening_questions || []), kbId, 'published', 'self', JSON.stringify(t.tools || [])]);
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '从模板创建智能体', `${name}（模板：${t.name}）`, req.ip, now()]);
  res.json({ code: 0, data: { id: info.lastInsertRowid, name } });
});

// ========== 桌面场景模板（A3）：预设场景一键创建桌面 Agent ==========
// 每个模板 = 智能体配置（prompt/tools） + 可选定时任务（cron）+ 展示元信息
const DESKTOP_TEMPLATES = [
  {
    id: 'daily-cleanup',
    icon: '📂',
    title: '每日整理下载目录',
    category: '文件整理',
    description: '每天定时扫描下载文件夹，按文件类型（图片/文档/压缩包/安装包）归类到对应子目录；超过7天的临时文件移至废纸篓。让桌面保持整洁。',
    operations: ['list_dir', 'file_read', 'file_write', 'mkdir'],
    prompt: '你是一个桌面整理助手。用户授权你在其电脑上执行文件操作。严格遵守：只操作下载目录（~/Downloads）内的文件，不得访问其他目录。每次整理前先 list_dir 了解当前结构，整理完成后通知用户摘要。',
    default_cron: '0 9 * * *', // 每天9:00
    tool_ids: ['local_exec'],
    opening_questions: ['帮我整理一下下载目录', '今天下载了什么'],
  },
  {
    id: 'screenshot-patrol',
    icon: '📸',
    title: '定时截图巡检',
    category: '自动化',
    description: '按设定时间间隔截图用户桌面，分析窗口分布与活跃应用。可用于：工作回顾、时间追踪、下班后检查是否有未保存的工作。截图仅用于当前对话，不存储。',
    operations: ['screenshot', 'window_list'],
    prompt: '你是一个桌面巡检助手。你有权限截图和查看窗口列表。截图后简要描述当前桌面上有哪些窗口，但不要读出用户私密内容。告诉用户截图已阅。截图仅在本次对话使用，不会保存。',
    default_cron: '',
    tool_ids: ['local_exec'],
    opening_questions: ['看看我在用什么', '截个图给我看看', '现在桌面上有什么窗口'],
  },
  {
    id: 'clipboard-translate',
    icon: '📋',
    title: '剪贴板即译',
    category: '效率工具',
    description: '监控剪贴板内容变化，将外文内容自动翻译为中文（或中文翻译为外文）并替换回剪贴板。支持中/英/日/韩四种语言识别。快捷操作：复制外文文本后，随即在本对话中即可收到翻译结果。',
    operations: ['clipboard_read', 'clipboard_write'],
    prompt: '你是一个翻译助手。用户会请你查看剪贴板内容并翻译。读取剪贴板后识别语种：若为外文翻译为中文，若为中文翻译为英文。翻译后展示译文，询问用户是否要写回剪贴板。',
    default_cron: '',
    tool_ids: ['local_exec'],
    opening_questions: ['帮我翻译一下剪贴板', '看看我复制了什么'],
  },
  {
    id: 'window-patrol',
    icon: '🪟',
    title: '窗口巡场提醒',
    category: '办公辅助',
    description: '按周期查看用户当前打开的窗口。当检测到游戏、视频等非办公窗口持续超过指定时长时，提示用户收心。也支持：帮忙找某个应用窗口，或者列出所有已打开窗口让用户选择焦点。',
    operations: ['window_list', 'window_focus'],
    prompt: '你是一个专注力助手。用户授权你定时查看桌面窗口。专注于三项任务：①用户说「找窗口」时列出所有窗口；②用户指定应用名时帮忙激活（window_focus）；③如果用户有特定提醒需求（如「注意我开了视频」），记住并在下次窗口列表中发现时提醒。不要对用户打开的窗口做价值判断。',
    default_cron: '',
    tool_ids: ['local_exec'],
    opening_questions: ['我现在开了什么窗口', '帮我找到微信窗口', '如果看到我在看视频提醒我'],
  },
  {
    id: 'meeting-countdown',
    icon: '⏰',
    title: '开会倒计时通知',
    category: '时间管理',
    description: '设定倒计时后定时提醒。常用场景：午休结束、会议前准备、项目截止。倒计时到期后自动触发系统通知。也支持「还有N分钟提醒我发消息」「几分钟后提醒我去开会」。',
    operations: ['notify'],
    prompt: '你是一个倒计时助手。用户会请你设置一个定时提醒。收到请求后，通过 notify 发送一条带提醒时间的系统通知。示例：用户说「5分钟后提醒我去开会」→ 你立即回复「已设定5分钟倒计时」，5分钟后用户会收到系统通知。重要：notify 仅支持发送通知文本，不支持精确的定时。请用你自身的推理来理解用户的时间要求，并在回复中明确告知用户提前量。',
    default_cron: '',
    tool_ids: ['local_exec'],
    opening_questions: ['5分钟后提醒我发消息', '帮我倒计时10分钟'],
  },
  {
    id: 'lock-and-clear',
    icon: '🔒',
    title: '一键锁屏清剪贴板',
    category: '安全',
    description: '一键快速锁屏 + 清空剪贴板中的文字内容，防止离开时信息泄露。剪切板清空后，读取剪贴板确认。适合临时离开工位时快速操作。',
    operations: ['screenshot', 'clipboard_read', 'clipboard_write'],
    prompt: '你是一个安全助手。用户的指令是「准备离开电脑了」。你的操作流程：① 截图确认当前桌面状态（让用户确认是哪个画面）；② 读取剪贴板内容展示给用户让其确认是否需要备份；③ 写入空字符串清空剪贴板；④ 告诉用户已就绪，提醒其按下屏幕锁（Command+Control+Q 或屏幕角热区）锁屏。注意：你无法直接触发系统锁屏（浏览器没有该 API），请在最后一步明确提示用户手动锁屏。',
    default_cron: '',
    tool_ids: ['local_exec'],
    opening_questions: ['我要离开了', '锁屏清理'],
  },
];

// 桌面场景模板列表（未配对设备的用户在展示层已有引导文案）
router.get('/desktop', (req, res) => {
  res.json({
    code: 0,
    data: { templates: DESKTOP_TEMPLATES },
  });
});

// ========== 校本场景模板（2026-12-22）：补齐 3 个需 MCP/管理系统项目的平台侧支撑 ==========
// 每个模板 = 智能体配置（prompt）+ 工作流草稿（画布导入 JSON）+ 数据库表种子（内建数据库）+ 知识库建设指引
const SCHOOL_TEMPLATES = [
  {
    id: 'inspection-diagnosis',
    icon: '🛤️',
    title: '铁道基础设施巡检诊断',
    project: '铁道工电学院 #4',
    category: '巡检诊断',
    description: '病害判识问答 + 检测规程检索 + 检测数据解读 + 巡检报告生成。数据解读通过工作流上传检测数据文件实现（无需外部系统对接）。',
    prompt: '你是铁路基础设施巡检诊断教学助手。功能：①病害判识与等级判定问答（依据知识库中的检测规程与判识标准）；②检测规程、技术规范智能检索；③检测数据解读——用户上传检测数据文件（CSV/JSON），你解读数据含义、判断异常模式；④辅助生成巡检/检测报告草稿。严格基于知识库回答，数据解读时先确认数据格式再分析。',
    workflow: {
      name: '检测数据解读与报告生成',
      nodes: [
        { id: 'start', type: 'start', position: [80, 200], data: { outputs: [{ name: 'data_file', type: 'file' }, { name: 'issue', type: 'text' }] } },
        { id: 'kb', type: 'knowledge', position: [320, 120], data: { kb_id: '{{kb}}', query: '{{issue}}' } },
        { id: '解读', type: 'llm', position: [560, 200], data: { prompt: '你是铁路检测数据分析专家。用户上传了检测数据文件（data_file）和问题（issue）。请：1) 确认数据格式与字段含义；2) 逐项解读数据，判断是否存在异常模式；3) 依据知识库中的判识标准给出病害等级判定建议；4) 生成巡检报告草稿。', model: 'deepseek-chat' } },
        { id: 'end', type: 'end', position: [800, 200], data: { inputs: [{ name: 'report', source: '解读', source_handle: 'text' }] } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'kb' }, { id: 'e2', source: 'kb', target: '解读' }, { id: 'e3', source: '解读', target: 'end' }],
    },
    db_tables: [],
    kb_guide: '上传：①铁路检测规程与病害判识标准（Word/PDF）；②现场典型病害案例文档；③结构健康监测算法说明。数据解读工作流需绑定本知识库。',
  },
  {
    id: 'finance-collab',
    icon: '💰',
    title: '高校业财协同财务智能体',
    project: '经济管理学院 #7',
    category: '财务协同',
    description: '财务政策问答 + 凭证草稿生成 + 银行流水匹配 + 报表编制 + 报销预检。凭证与流水处理通过上传数据文件 + 工作流实现（无需财务系统 API 对接；核算/支付由财务人员确认）。',
    prompt: '你是高校财务协同教学助手。功能：①财务政策查询（依据知识库中的学校财务制度）；②原始凭证信息提取——用户上传凭证数据文件，你提取关键信息、分类经济业务、匹配会计科目、生成记账凭证草稿；③银行流水匹配——用户上传流水文件与台账文件，你逐项匹配、定位差异；④报表草稿编制——多来源数据清洗汇总生成报表草稿；⑤报销材料预检——依据制度检查材料完整性并生成补充清单。所有输出均为草稿，最终由财务人员确认。',
    workflow: {
      name: '凭证草稿生成与流水匹配',
      nodes: [
        { id: 'start', type: 'start', position: [80, 200], data: { outputs: [{ name: 'voucher_file', type: 'file' }, { name: 'match_files', type: 'file' }, { name: 'issue', type: 'text' }] } },
        { id: '政策检索', type: 'knowledge', position: [320, 100], data: { kb_id: '{{kb}}', query: '{{issue}}' } },
        { id: '凭证处理', type: 'llm', position: [560, 160], data: { prompt: '处理用户上传的凭证数据文件（voucher_file）：1) 提取关键信息（日期/金额/往来单位/业务摘要）；2) 经济业务分类；3) 匹配会计科目；4) 生成记账凭证草稿（含借方/贷方分录）。输出标准会计凭证格式。', model: 'qwen-plus' } },
        { id: '流水匹配', type: 'llm', position: [560, 300], data: { prompt: '对比用户上传的银行流水文件与业务台账（match_files）：逐项匹配金额/日期/往来单位，标记未达账项与差异，生成差异定位清单与待处理事项汇总。', model: 'qwen-plus' } },
        { id: 'end', type: 'end', position: [800, 220], data: { inputs: [{ name: '凭证草稿', source: '凭证处理', source_handle: 'text' }, { name: '差异清单', source: '流水匹配', source_handle: 'text' }] } },
      ],
      edges: [{ id: 'e1', source: 'start', target: '政策检索' }, { id: 'e2', source: '政策检索', target: '凭证处理' }, { id: 'e3', source: 'start', target: '流水匹配' }, { id: 'e4', source: '凭证处理', target: 'end' }, { id: 'e5', source: '流水匹配', target: 'end' }],
    },
    db_tables: [],
    kb_guide: '上传：①学校财务管理制度与报销标准；②会计科目表；③票据管理规范；④财务流程文档。凭证生成与流水匹配均基于上传文件工作流实现。',
  },
  {
    id: 'training-share',
    icon: '🏫',
    title: '实训场所开放共享管理',
    project: '教务处 #11',
    category: '资源管理',
    description: '资源台账（内建数据库）+ 预约审批（工作流）+ 绩效统计分析（AI）+ 安全准入管理。台账与预约用平台内建数据库+工作流实现，替代独立管理系统。',
    prompt: '你是实训场所开放共享管理助手。功能：①资源台账管理——通过内建数据库表维护实训室/设备台账；②预约审批——教师提交预约申请（工作流），系统按规则审批并记录；③绩效统计分析——按时间段统计利用率/服务人次/安全记录，AI 生成分析报告；④安全准入管理——记录准入培训与检查结果；⑤成果展示——汇总开放共享成果数据。所有台账数据通过平台内建数据库维护。',
    workflow: {
      name: '预约申请审批流',
      nodes: [
        { id: 'start', type: 'start', position: [80, 200], data: { outputs: [{ name: 'apply_form', type: 'text' }] } },
        { id: '审批', type: 'llm', position: [320, 200], data: { prompt: '你是实训场所预约审批助手。解析预约申请（apply_form）：①申请内容（实训室/设备/时间/用途）；②合规检查（是否冲突/设备可用/安全准入）；③审批决策（通过/驳回+理由）；④生成审批记录文本（供台账表登记）。', model: 'qwen-plus' } },
        { id: 'end', type: 'end', position: [560, 200], data: { inputs: [{ name: '审批记录', source: '审批', source_handle: 'text' }] } },
      ],
      edges: [{ id: 'e1', source: 'start', target: '审批' }, { id: 'e2', source: '审批', target: 'end' }],
    },
    db_tables: [
      { name: 'training_rooms', display_name: '实训室台账', columns: [{ name: 'room_name', type: 'text' }, { name: 'equipment', type: 'text' }, { name: 'status', type: 'text' }, { name: 'updated_at', type: 'text' }] },
      { name: 'reservations', display_name: '预约记录', columns: [{ name: 'applicant', type: 'text' }, { name: 'room', type: 'text' }, { name: 'purpose', type: 'text' }, { name: 'approve_result', type: 'text' }, { name: 'created_at', type: 'text' }] },
    ],
    kb_guide: '上传：①实训室管理制度；②开放共享管理办法；③安全准入规范。台账与预约数据通过内建数据库表维护。',
  },
  {
    id: 'device-upgrade',
    icon: '🔧',
    title: '设备条件升级与技能评价',
    project: '教务处 #12',
    category: '设备管理',
    description: '设备台账（内建数据库）+ 实训项目库 + 技能训练支撑 + 技能评价分析（AI）+ 成果固化。台账与项目库用平台内建数据库实现，替代独立管理系统。',
    prompt: '你是实训设备与技能评价管理助手。功能：①设备台账管理——通过内建数据库表维护设备清单（编号/位置/状态/更新记录）；②实训项目库——维护项目与设备关联；③技能训练支撑——按设备条件推荐实训项目；④技能评价分析——汇总过程数据，AI 生成技能评价分析报告；⑤成果固化推广——汇总优秀案例。所有台账数据通过平台内建数据库维护。',
    workflow: {
      name: '技能评价分析',
      nodes: [
        { id: 'start', type: 'start', position: [80, 200], data: { outputs: [{ name: 'eval_data', type: 'text' }] } },
        { id: '分析', type: 'llm', position: [320, 200], data: { prompt: '你是技能评价分析专家。基于训练过程数据（eval_data）：①汇总各项目技能达成情况；②识别共性薄弱环节；③生成技能提升建议；④输出评价分析报告。', model: 'deepseek-chat' } },
        { id: 'end', type: 'end', position: [560, 200], data: { inputs: [{ name: '评价报告', source: '分析', source_handle: 'text' }] } },
      ],
      edges: [{ id: 'e1', source: 'start', target: '分析' }, { id: 'e2', source: '分析', target: 'end' }],
    },
    db_tables: [
      { name: 'devices', display_name: '设备台账', columns: [{ name: 'device_no', type: 'text' }, { name: 'location', type: 'text' }, { name: 'status', type: 'text' }, { name: 'updated_at', type: 'text' }] },
      { name: 'projects', display_name: '实训项目库', columns: [{ name: 'project_name', type: 'text' }, { name: 'required_devices', type: 'text' }, { name: 'status', type: 'text' }] },
    ],
    kb_guide: '上传：①设备管理制度；②技能评价标准；③实训项目规范。台账数据通过内建数据库表维护。',
  },
];

// 校本场景模板列表
router.get('/school', (req, res) => {
  res.json({ code: 0, data: { templates: SCHOOL_TEMPLATES } });
});

// 从校本模板一键创建：智能体 + 内建数据库表（工作流草稿返回供画布导入）
router.post('/school/:id/create', (req, res) => {
  const t = SCHOOL_TEMPLATES.find(x => x.id === req.params.id);
  if (!t) return res.json({ code: 404, msg: '模板不存在' });
  const suffix = (req.body || {}).name_suffix || '';
  const name = t.title + (suffix ? `-${suffix}` : '');
  const spaceId = dal.getq('SELECT id FROM spaces WHERE type=? AND owner=? LIMIT 1', ['personal', req.user.username])?.id || 0;
  const info = dal.runq(`INSERT INTO agents (name,description,type,space_id,category,prompt,model,temperature,context_rounds,max_reply,opening,opening_questions,kb_id,status,source,tools,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'),datetime('now','localtime'))`, [name, t.description, 'other', spaceId, t.category, t.prompt, 'qwen-plus', 0.3, 10, 2048, '', JSON.stringify([]), null, 'draft', 'self', JSON.stringify([])]);
  const agentId = Number(info.lastInsertRowid);
  // 创建内建数据库表种子
  const createdTables = [];
  for (const tbl of (t.db_tables || [])) {
    try {
      const ti = dal.runq(`INSERT INTO app_tables (name,display_name,description,columns,max_rows,owner,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?)`, [tbl.name, tbl.display_name || '', '校本模板种子表', JSON.stringify(tbl.columns || []), 5000, req.user.username, now(), now()]);
      createdTables.push({ name: tbl.name, id: Number(ti.lastInsertRowid) });
    } catch (e) { /* 表已存在则跳过 */ }
  }
  dal.runq('INSERT INTO op_logs (username,action,detail,ip,created_at) VALUES (?,?,?,?,?)', [req.user.username, '从校本模板创建', `${name}（模板：${t.id}，表：${createdTables.length}个）`, req.ip, now()]);
  res.json({ code: 0, data: { id: agentId, name, tables: createdTables, workflow: t.workflow || null, kb_guide: t.kb_guide || '' } });
});

module.exports = router;
module.exports.TEMPLATES = TEMPLATES; // 商业化 insights 复用同一份模板定义
