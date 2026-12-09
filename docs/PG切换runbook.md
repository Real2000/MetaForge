# MetaForge PostgreSQL 切换 Runbook（M6 / D-5）

> 版本：1.0（2026-11-24，PG-4）
> 决策口径（D-5 已拍板）：**停机直切 + 迁移前 sqlite 快照保留 7 天 + 切换后灰度观测**。
> 本手册全部步骤均经三轮全链演练实证（见 §6 演练记录），命令可直接复制执行。
> RTO 目标：≤30 分钟（实测回滚 2 分钟内，见 §6）。

---

## 0. 适用范围与前置条件

| 项 | 要求 |
|---|---|
| PG 实例 | PostgreSQL ≥ 13（生产基线 16；容器化部署时镜像 postgres:16-alpine 同源） |
| 数据库角色 | **必须以非超户业务角色持有库**（如 mt7_app）。超户永远绕过 RLS，FORCE 也拦不住——RLS 隔离语义成立的硬前提 |
| 磁盘 | 目标库空间 ≥ sqlite 库大小 × 3（含索引与事务余量） |
| 代码版本 | 切换目标版本必须包含 PG-1~PG-3（RLS 全量 / 桥优化 / migrate-to-pg.js） |
| 停机窗口 | 预估 = 搬运时长 + 启动观测（当前规模实测全程 <5 分钟，窗口留 30 分钟） |

**关键红线（实证踩坑，违反即失败）：**

1. `CREATE DATABASE` 必须带 `OWNER <业务角色>`；
2. 若需重建 `public` schema，**必须由业务角色执行**（或超户执行时带 `AUTHORIZATION <业务角色>`）——
   超户裸 `CREATE SCHEMA public` 会让 owner=postgres，业务角色无 CREATE 权限，服务启动报
   `no schema has been selected to create in`（演练二轮实锤）；
3. **`AGENT_DATA_DIR` 保持 `data/` 不变**——加密密钥 `data/encryption.key` 必须沿用，
   否则 secrets 等密文全部解不开；
4. schema 的唯一真相来源是 db.js 启动链（含 config.js / sso.js 惰性建表）——
   **禁止手工建表**，migrate-to-pg.js 对缺表 fail-fast 会兜底拦截。

---

## 1. 切换前检查（S0）

```bash
cd <项目根>
# 1) 服务健康、当前驱动确认（应为 sqlite）
curl -sf http://localhost:3210/api/health && echo
grep -c 'AGENT_DB_DRIVER' db.env 2>/dev/null || echo "db.env 不存在（sqlite 模式）"
# 2) PG 实例连通 + 业务角色可用
psql "<PG_CONN>" -c "SELECT current_user, current_database();"
# 3) 目标库不存在的表 = 0（若目标库曾用过，建议直接换新库名，避免残留）
```

## 2. 停机直切步骤（S1~S7）

### S1 停服务（冻结写入）

```bash
bash 停止平台.command
```

### S2 sqlite 快照（回退锚点，保留 7 天）

```bash
cp data/platform.db "data/platform.db.bak-$(date +%Y%m%d-%H%M%S)"
ls -la data/*.bak-*   # 确认快照生成
```

> WAL 模式下建议同时用 sqlite 备份 API 做一致性快照（或停服后 cp——S1 已停服，cp 即安全）。

### S3 建 PG 库（新库名）

```bash
psql "<PG_ADMIN_CONN>" -c "CREATE DATABASE metaforge OWNER mt7_app;"
```

### S4 PG 模式首启建 schema（完整启动链，随后退出）

```bash
AGENT_DB_DRIVER=pg PG_CONN='<业务角色连接串>' node -e \
  "require('./src-server/db'); require('./src-server/lib/config'); require('./src-server/lib/sso');"
```

预期日志（三段缺一不可）：
- `[migrate] 完成 N/N 项迁移`（N=当前迁移步总数）
- `[db][MT-7] RLS 已应用 68 张租户内容表（FORCE + tenant_isolation…）`
- `[db][PG-1] 写路径租户列注入已启用`

### S5 全量搬运 + 对账

```bash
PG_CONN='<业务角色连接串>' node scripts/migrate-to-pg.js
```

**验收硬指标**：末行必须为 `✅ 全表对账 diff = 0`，退出码 0。
任何 `✗` 行都表示对应表失败——修复后重跑（工具幂等，重跑=TRUNCATE 重搬，安全）。

- 搬运时长实测：2683 行 / 3 秒。线性外推：`预估秒数 ≈ 总行数 × 1.1ms / 1000`（含对账双读）；
- WARNING 类（源缺列按 NULL 填充）：旧库缺新功能列时的预期行为，不阻塞；治本走迁移步补列；
- sqlite-vec 虚表组（vec_kb_N 及 _info/_chunks/_rowids/_vector_chunksNN 影子表）：自动跳过——派生索引可重建、PG 端无此结构（SW-1 前置复检发现：合成数据演练未覆盖，生产快照首跑即踩中 fail-fast）；
- kb_chunks.embedding 三态混存（H:/B3: 前缀 JSON、裸 JSON、float32 BLOB）：文本自动转 AI-02 float32 BLOB 后搬运（按原始字节直转 = 切换后向量静默失效）；已是 BLOB 的原样直通。

### S6 切换驱动（写 db.env）

```bash
cat > db.env <<'EOF'
AGENT_DB_DRIVER=pg
PG_CONN=postgres://<user>:<password>@<host>:5432/metaforge
AGENT_PG_CONTAINER=mt7-poc-pg
EOF
```

> `db.env` 由「启动平台.command」自动加载（PG-4 起）；**密码明文落盘风险自负**——生产建议改用
> PG 侧 trust/证书或部署密钥管理后仍走 db.env 引用。db.env 加入 .gitignore（切换后确认）。
> `AGENT_PG_CONTAINER`（SW-1 拍板）：显式指定 PG 容器名，免去 dailyBackupPg 的 docker ps 端口自动
> 探测在多栈宿主机上的顺序不确定性；配套加固：容器重启策略已设 `unless-stopped`。

### S7 PG 模式启动 + 验收锚点

```bash
bash 启动平台.command    # 预期日志：[i] 已加载数据库配置 db.env（AGENT_DB_DRIVER=pg）
curl -sf http://localhost:3210/api/health && echo
```

**S7 验收一条命令化（SW-1④ 交付）**：

```bash
BASE_URL=http://localhost:3210 PG_CONN=<切换目标连接串> \
  SW_SQLITE=data/platform.db.bak-<S2快照名> npm run sw-verify
```

工具收敛四组锚点：health（10 次重试）/ 双侧计数锚点（核心七表必须相等；op_logs 漂移容忍——起服后 ops
审计天然写入，只报告不判死）/ RLS 三态探针（基线 0、不存在租户 0、探针租户 >0）/ 序列健康（last ≥ max）。
退出码 0=通过，可反复重跑（全部只读）。手工兜底（工具不可用时）：

```bash
# sqlite 侧（快照）
sqlite3 data/platform.db.bak-* "SELECT COUNT(*) FROM messages; SELECT COUNT(*) FROM sessions; SELECT COUNT(*) FROM users;"
# PG 侧
psql "<PG_CONN>" -At -c "SET app.tenant_id='platform'; SELECT COUNT(*) FROM messages; SELECT COUNT(*) FROM sessions; SELECT COUNT(*) FROM users;"
```

> 计数抽样覆盖：users / tenants / agents / sessions / messages / kb_chunks / workflow_runs。
> 注意 PG 侧查询租户内容表必须 `SET app.tenant_id='platform'`（FORCE RLS 生效，见 §5）。
> sw-verify 的计数以探针租户视角读（SW-1 E2E 实测：不带上下文直数租户内容表恒 0）。

---

## 3. 切换后观测（首 24 小时）

| 观测项 | 方式 | 预期 |
|---|---|---|
| 健康检查 | `curl :3210/api/health` 每 5 分钟 | 恒 200 |
| 错误日志 | `tail -f logs/server.log` | 无 pg-bridge 超时/RLS 报错 |
| 登录链路 | 平台超管 + 普通用户各登录一次 | 均成功 |
| 会话写入 | 发起一次对话 | messages 落库、token 正常 |
| 租户隔离抽查 | 租户 A 建智能体，租户 B 列表不可见 | RLS 隔离成立 |
| 自增健康 | 连续创建两条记录 | 无 `duplicate key`（序列对齐生效） |
| 性能 | `node .temp/bench-bridge.js`（或在测试库跑） | withTenant P95 < 1.5ms |

**已知降级（切换后生效，均为登记项）：**

- 全文检索 FTS5 影子表不迁（PG 方言建表跳过）——BM25 走内存通道（retriever 方言判定），召回结果不回退；
- `ops` 每日备份 `VACUUM INTO` 在 PG 模式静默降级（sqlite 专有）——**PG 侧备份须另行安排 pg_dump**（M7 OPS-3 排期，切换前必须有临时 crontab 兜底）；
- 结构锚点告警：切换后 PG 端首次自算锚点，可能有一条 `[migrate] 结构漂移告警`——属预期（sqlite 锚点跨方言口径差 + 惰性建表补列时序），重锚后重启收敛（SW-2 实测：首启告警 → 第三次启动 0 告警），跑一次 `node scripts/migrate.js up` 并重启即重锚消除。

---

## 4. 回滚预案（RTO 实测 ≈ 2 分钟）

**触发条件**（满足其一）：
- 验收锚点计数不一致且 15 分钟内无法定位；
- 服务启动失败 / 核心链路（登录、对话）不可用；
- 出现数据正确性事故（错租户可见、写入丢失）。

**回滚步骤：**

```bash
bash 停止平台.command
rm db.env                      # 删切换点即回 sqlite
bash 启动平台.command           # 数据 = S2 快照点（停机窗口内无新写，零丢失）
```

**回滚后差异处理**：停机直切在 S1 冻结写入，回滚即回到冻结点，**理论上零丢失**；
但若回滚发生在「切换后已运行并产生新数据」的场景（先验收再观测期），PG 侧新写入需按
`op_logs`/`messages` 时间戳手工回补——触发条件中已要求尽早发现，避免此态。

sqlite 快照自 S2 起保留 **7 天**（D-5 拍板），过期后由值班删除。

---

## 5. 已知项与排期关联

| 项 | 状态 | 去向 |
|---|---|---|
| VACUUM INTO 备份降级 | OPS-3 已补轨：dailyBackupPg（pg_dump -Fc） | 已交付（SW-1 真实起服上下文实测端到端） |
| FTS5 全文检索 | 降级内存 BM25 | PG-5：10 万分块实测收口 |
| dm（达梦）方言 | MERGE 模板未落地 | M9 信创第一档 |
| 平面表 21 张无 RLS | 应用层防线 | 设计如此（共享配置语义） |
| PG→sqlite 反向工具 | 无 | D-5 拍板走快照回退，不建反向工具 |

---

## 6. 演练记录归档（2026-11-24，PG-3/PG-4 联合演练）

| 轮次 | 内容 | 结果 |
|---|---|---|
| 一 | 全量搬运对账（126 表 / 2674 行） | 124/124 表 diff=0；2 表列漂移暴露（expert_catalog/sub_agent_library 缺 created_by）→ 治本迁移步 141/142 |
| 二 | 补列后重置演练库重跑 | 全表 diff=0；缺列 NULL 填充路径实证；**踩坑**：超户裸建 public schema → 启动报 no schema（改 AUTHORIZATION 修复） |
| 三 | 生产补列落地后终形态 | 124 表 / 2683 行全 diff=0、无警告；生产重启健康检查通过、锚点重锚一致 |
| 四 | **本 runbook 全流程验收演练**（S1~S7 + 回滚，演练库 metaforge） | 切换全程 35 秒（S4 建链 5s + S5 搬运 3.6s + S7 启动+健康检查 7s）；**验收锚点 8/8 一致**（users/tenants/agents/sessions/messages/kb_chunks/workflow_runs/op_logs 双侧计数全等）；RLS 抽查：业务角色无上下文 messages=0 行（FORCE 拦截）、platform 逃逸=309 行；序列健康三表 seq=MAX+1；**回滚 RTO 实测 10 秒**（目标 ≤30 分钟）；演练库已按数据最小化原则 DROP |
| 五 | **SW-1 切换前置复检**（2026-11-25，生产 VACUUM INTO 快照实搬，演练库 metaforge_sw1） | S4 建链 145/145 迁移 + RLS 68 表 + health OK；S5 **124 表 / 2929 行 diff=0（3.7s）**——实跑生产快照抓出并修复两个窗口必炸点：①sqlite-vec 虚表组 fail-fast（自动跳过）②embedding 三态混存（文本→AI-02 BLOB 转换，直转字节会令向量静默失效）；八表锚点双侧全等；回退演练：**热重启 1s**（切换夜真实形态），隔离目录首启 75s 为当日 ops 补跑一次性成本；dailyBackupPg 真实起服上下文端到端跑通；`npm run sw-verify` 验收工具交付并 E2E 全绿 |
| 六 | **SW-2 生产切换执行**（2026-12-01 10:00 窗口；用户拍板由 12-05 提前至当日，12-05 窗口取消） | **一次成功，零回滚**：S1 停服+S2 快照 6s → S3 建库（metaforge OWNER mt7_app）→ S4 建链 7s（145/145 迁移 + RLS 68 表 + 租户列注入）→ S5 搬运 5s（**124 表 / 2981 行 diff=0**，序列同步 120 表，bm25_tsv 回填 68 行）→ S6 db.env → S7 启动+health；`sw-verify` **三次复跑全绿**（八表锚点双侧全等：users 8 / tenants 1 / agents 38 / sessions 92 / messages 309 / kb_chunks 68 / workflow_runs 62 / op_logs 1375；RLS 三态 0/0/38；序列 8 表 last≥max）。结构漂移告警实测：首启告警 sso_providers/_config（sqlite 锚点跨方言口径差 + 惰性建表补列时序）→ 重锚后第三次启动 **0 告警**收敛（原「一次 up 即消」口径修正为「重锚+重启收敛」）。sqlite 快照 `platform.db.bak-20261201-100134` 冻结保留（D-5 7 天）；切换全程平台停机约 3 分钟（含验收文档操作），核心 S1~S7 约 40 秒 |
| 七 | **SW-4 sqlite 归档下线**（2026-12-09 执行；SW-3 观测期满 7 天无回退，用户 2026-12-01 授权期满后执行） | **验收对照：SW-3 观测期满 7 天无回退 → sqlite 归档完成**。观测期 12-01 10:00～12-08 10:00 全程驱动 pg、无 sqlite 回退事件（期内 12-02 生产由本机迁往阿里云 ECS、12-07 域名上线，ECS 侧 AGENT_DB_DRIVER=pg 恒定、无 sqlite 文件；观测期内唯一含「sqlite」字样日志为 sqlite-vec 向量扩展降级（向量检索回落全表扫描），属已知非数据库回退）。`node scripts/sw-archive-sqlite.js` 四道守卫全过：守卫1 pg ✓／守卫3 观测期 8.0 天 ≥ 7 ✓／守卫4 无 sqlite 句柄 ✓／守卫2 health——本机服务于 12-02 17:06 随生产迁 ECS 优雅停机（脚本 localhost:3210 前提失效，按预设「异常即停」报告用户），经用户 2026-12-09 确认口径（生产已迁 ECS，以 ECS health 为准）后经 SSH 隧道将本机 3210 转发至 ECS 生产 health 端点实测命中。归档落盘：`data/archive/sqlite-main-2026-12-09011146.db`（3.1MB）+ 两组 S2 快照（`bak-20261124-144517` 演练锚点 / `bak-20261201-100134` 切换锚点）及 -shm/-wal 共 7 文件 ≈ 9.3MB（移动非删除，回退能力保留），校验和清单 `data/archive/CHECKSUMS-SW4-2026-12-09011146.txt` 全量 sha256；核验：`data/` 无 platform.db* 残留、归档后生产 health 复检 OK。**单库状态确认：生产唯一数据库 = PG metaforge，sqlite 全量归档于 data/archive/** |

实测基线：搬运 3.6 秒 / 2683 行；PG 模式全链冷启动 5.87s；生产 PG 模式启动+健康检查 7s；回滚（停-删-启-健康检查）10s；SW-1 生产快照实搬 2929 行 / 3.7s、回退热重启 1s（隔离目录首启含当日 ops 补跑 75s——切换夜回退目标目录为生产 data，当日任务已跑过，属热形态）。

---

## 附：快速参考卡

```bash
# 切换（全部按 §2 顺序，此处仅速查）
bash 停止平台.command && cp data/platform.db data/platform.db.bak-$(date +%Y%m%d-%H%M%S)
psql <admin> -c "CREATE DATABASE metaforge OWNER mt7_app;"
AGENT_DB_DRIVER=pg PG_CONN=… node -e "require('./src-server/db');require('./src-server/lib/config');require('./src-server/lib/sso')"
PG_CONN=… node scripts/migrate-to-pg.js        # 必须 diff = 0
echo -e "AGENT_DB_DRIVER=pg\nPG_CONN=…\nAGENT_PG_CONTAINER=mt7-poc-pg" > db.env && bash 启动平台.command
BASE_URL=http://localhost:3210 PG_CONN=… SW_SQLITE=<S2快照> npm run sw-verify   # S7 验收一条命令

# 回滚
bash 停止平台.command && rm db.env && bash 启动平台.command
```

> AI生成
