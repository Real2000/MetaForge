# MetaForge

企业级智能体平台（品牌名 **MetaForge**）：面向私有化部署的智能体构建、知识库检索、多智能体编排与商用运营一体化平台，包含**前台 7 大模块 + 管理后台 10 大模块**。

- 后端：Node.js + Express，默认 SQLite（零外部服务依赖），可切换 PostgreSQL 与信创数据库（人大金仓、达梦）
- 前端：原生 ES Module 单页应用，零构建链、零 CDN 依赖
- 商用能力：多租户隔离（RLS 行级安全）、套餐配额、账单发票、License 版本分级（社区版 / 专业版 / 企业版）

## 功能清单

### 前台（用户侧）

| 模块 | 能力 |
|---|---|
| **前台首页** | 统一 AI 对话入口：多模型下拉切换、历史会话管理、SSE 流式输出、快捷问题 |
| **智能体** | 「企业智能体 / 数字员工 / 部门AI助理」三级矩阵；对话页含开场白与预置问题；数字员工视图支持三步创建（基本配置 → AI 模型配置 → 页面配置） |
| **知识库** | 知识库 CRUD、文件上传与分段解析、召回测试（TopN/相似度阈值/得分排序） |
| **任务管理** | 智能体任务：立即执行 / Cron 定时（五段表达式校验）、启停、执行记录追溯 |
| **套餐与定价** | `#/pricing` 免登录价格页：免费版/专业版/企业定制三档卡片对比 + FAQ + 企业定制表单（提交即入后台线索跟进，60s 频控） |
| **账单与发票** | `#/billing`：近 6 月用量月度聚合 + 套餐费一览 + 按月申请发票（抬头/税号/邮箱校验）；开票/驳回结果站内信通知 |
| **使用分析** | `#/insights`：本周调用/活跃智能体/已发布/累计统计，名下智能体逐个运营数据（调用/活跃用户/知识库召回率）+ 规则引擎优化建议（未发布/零调用/缺开场白）+ 行业最佳实践模板推荐 |

### 管理后台（仅管理员）

| 模块 | 能力 |
|---|---|
| **数据看板** | 智能体/用户/知识库/Token/任务统计卡片；活跃用户、Token 消耗、智能体增长趋势图；对话数/用户数/Token 消耗 TOP10 |
| **智能体管理** | 列表（筛选/搜索/发布/下架/编辑/删除）+ 空间管理（企业-部门-个人三级）+ 智能体测评（数据集 + AI 批量自动评分）+ **外挂搭建**（跳转 Coze/Dify 工作台搭建智能体后同步回来统一纳管） |
| **知识库管理** | 台账管理（启停/编辑/删除）、外部知识库登记、知识库迁移 |
| **接入管理** | 第三方智能体平台（Coze 扣子 / Dify / 自定义）纳管：连接测试、智能体同步、搭建页地址配置与「前往搭建」跳转（外挂搭建跳转地址：扣子 → coze.cn/space，Dify → dify.ai/zh 官方中文站；自部署平台在接入管理中配置自己的地址） |
| **模型接入** | OpenAI 兼容多供应商（魔芋AI/阿里百炼/火山引擎/深度求索/OpenAI）：配置 API Key、同步模型、连通测试、设默认 |
| **安全合规** | 敏感词分类管理、输入/输出双向拦截开关、命中计数、批量导入、CSV 导出、拦截统计 TOP |
| **系统监控** | 服务监控（CPU/内存/磁盘真实指标 + 90 秒实时曲线）、操作日志（分页/搜索）、异常日志 |
| **运营监控** | 空间/智能体分布、活跃与留存趋势、全平台会话审计（可查看对话内容） |
| **对话质量** | 满意度/解决率统计、待改进对话（差评+未解决）列表与完整问答查看 |
| **商业化管理** | `#/admin/biz` 双 Tab：企业定制线索跟进（状态流转 new→contacted→won/lost + 备注）与发票申请处理（开票/驳回 → 站内信闭环，Tab 角标实时未读数） |

## 快速启动

### macOS / Linux
双击 `启动平台.command`（或终端执行 `./启动平台.command`）

### Windows
双击 `启动平台.cmd`

### 手动启动
```bash
npm install
node server.js     # 或 npm start
```

启动后访问 **http://localhost:3210/**

环境要求：Node.js ≥ 18（见 `package.json` engines）。

### 演示账号

| 账号 | 密码 | 角色 |
|---|---|---|
| admin | admin123（首次登录强制改密） | 管理员（可进管理后台） |
| demo | demo123（首次登录强制改密） | 普通用户（仅前台） |

> ⚠️ 安全提醒：所有弱口令账号首次登录必须修改密码。生产环境请将 admin 密码更新为强口令（示例种子已内置强口令，请按自身密码策略替换）。

### 重置数据
```bash
npm run reset   # 删除数据库，重启后自动重建种子数据
```

## 技术架构

- **后端**：Node.js + Express + better-sqlite3（WAL 模式）；数据层提供方言抽象，支持切换 PostgreSQL（`db.env` 配置）及信创数据库（人大金仓、达梦）
- **多租户**：PostgreSQL 模式下启用 RLS 行级安全，租户数据物理隔离；配额、审计、会话审计全链路租户收敛
- **前端**：原生 ES Module 单页应用（hash 路由），零构建链、零 CDN 依赖
- **图表**：ECharts（Apache-2.0，见 `public/vendor/`）
- **文档预览**：docx / xlsx / pptx / pdf 浏览器端预览（docx-preview、SheetJS、pptx-preview、pdf.js）
- **检索**：内置语义检索引擎（SQLite 向量扩展 sqlite-vec / PG tsvector + GIN），召回测试可调 TopN 与相似度阈值
- **调度**：内置五段 Cron 解析器，30 秒扫描自动触发定时任务
- **安全**：HMAC 无状态 token、管理员/普通用户双角色、路由级权限拦截、CSP 内容安全策略、操作/异常双日志审计
- **License 版本分级**：Ed25519 签名的社区版/专业版/企业版授权（`data/license.json`），失效自动降级社区版，不阻塞启动

## 目录结构

```
metaforge/
├── server.js              # 服务入口（挂载全部路由 + 调度器）
├── src-server/
│   ├── db.js              # Schema + 迁移框架 + 种子数据（首启自动灌入）
│   ├── lib/               # auth / llm / retriever / dal（方言抽象）/ edition（License）…
│   └── routes/            # auth / agents / chat / knowledge / tasks / providers / platforms / security / logs / stats …
├── public/
│   ├── index.html / css/app.css
│   ├── vendor/            # 第三方前端库（echarts、docx-preview、xlsx、pptx-preview、pdfjs、jszip，各含原许可证）
│   └── js/                # app.js（路由）+ api.js + ui.js + chat-component.js
│       ├── front/         # home / agents / chat / knowledge / tasks / square …
│       └── admin/         # dashboard / agents / knowledge / access / models / security / monitor / operation …
├── scripts/               # reset / 迁移与验收工具
├── test/                  # smoke（全量冒烟）+ tenant-e2e（多租户端到端）
├── docs/                  # 部署手册 / 用户指南 / 管理员操作手册 / FAQ 等运营文档
├── 启动平台.command        # macOS/Linux 一键启动
├── 启动平台.cmd            # Windows 一键启动
└── data/                  # 运行时数据（数据库、上传文件；不随仓库分发）
```

## 跨平台说明

- Windows / macOS / Linux 三端同一套代码，Node.js ≥ 18
- `fs.statfsSync`（磁盘监控）在 Node 18.15+ 全平台可用；若旧版本 Node 上异常，磁盘卡片会显示 "-" 不影响其他功能
- 路径处理全部使用 `path.join`，无硬编码分隔符

## 部署与运维

- 快速上手见上文「快速启动」；生产部署、参数调优、备份恢复详见 **docs/部署手册.md**
- 日常运营（模型接入、平台纳管、安全合规、监控排障）详见 **docs/管理员操作手册.md**
- 数据库切换：默认 SQLite 零依赖；切换 PostgreSQL（含信创双轨人大金仓/达梦）见 **docs/PG切换runbook.md**
- 运行自检：`npm test`（全量冒烟 + 多租户 e2e）；License 部署后自检 `node scripts/verify-license.js --file data/license.json`

## 文档索引

| 文档 | 内容 |
|---|---|
| docs/用户指南.md | 终端用户使用说明 |
| docs/管理员操作手册.md | 后台管理与运维 |
| docs/部署手册.md | 安装、部署、升级、回滚 |
| docs/常见问题FAQ.md | 高频问题排查 |

## 安全

- 安全策略与漏洞上报方式见 **SECURITY.md**
- 内置安全能力：敏感词双向拦截、路由级权限、CSP、密钥加密存储、多租户 RLS 隔离、操作审计日志
- 商用授权：详见 **docs/License功能矩阵.md**（社区版基础能力不受限，不锁死不裸奔）

## 参与贡献

见 **CONTRIBUTING.md**（提交规范、测试要求、代码风格）。

## 许可证

- 本项目以 **Apache License 2.0** 开源，见 [LICENSE](LICENSE)；第三方组件清单及许可证见 [NOTICE](NOTICE)
- `public/vendor/` 内置的前端第三方库（ECharts、docx-preview、SheetJS、pptx-preview、pdf.js、JSZip）各自以原许可证分发，各目录内保留原许可文件

---
*运行数据目录 `data/` 不随仓库分发；生产环境请自行做好备份策略。*

> AI生成
