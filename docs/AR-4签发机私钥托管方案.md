# AR-4 签发机私钥托管方案

> 版本：v1.0（2026-12-01）　适用：MetaForge v1.2 私有化交付 / License 授权体系
> 关联代码：`src-server/lib/edition.js`（验签端）、`scripts/issue-license.js`（签发端）、`scripts/verify-license.js`（自检端）
> 关联文档：《License 功能矩阵》《License 密钥轮换指南》（历史版，已由本文取代轮换章节）

---

## 一、背景：原方案的三处硬伤

M13 AR-4 立项前，License 体系是「单公钥常量 + 明文私钥 + 无台账」：

| 编号 | 问题 | 后果 |
|---|---|---|
| A1 | `edition.js` 只内置**一个** `PUBLIC_KEY_HEX`，换钥必须改常量并**重新发版** | 发版当天之前签发的全部 License 立即验签失败，客户被迫停服升级——轮换等于断档 |
| A2 | 签发私钥以**明文 PEM** 落在签发机（仅 600 权限兜底） | 磁盘镜像、Time Machine、云同步盘、误提交任一环节泄露即等于「永久可自签」；泄露后无任何技术手段区分真票与伪票 |
| A3 | 签发行为**无审计台账** | 无法回答「哪张票、什么时间、用哪把钥、给哪个客户签发」，商务对账与失陷溯源只能靠人工回忆 |

此外，`edition.js` 顶部无条件 `require('./dal')` 会连锁初始化数据库，导致**签发机离线跑签发工具时误建业务库**（与「签发机不接触业务数据」的隔离原则冲突）。

## 二、方案总览

```
                 ┌──────────────── 签发机（离线/隔离，私钥只存在于此） ────────────────┐
                 │  ~/license-signing/                                                │
                 │    prod.key        加密 PEM（aes-256-cbc，600）                     │
                 │    prod.key.kid    kid 旁路记录（600）                              │
                 │    issue-ledger.jsonl   签发台账（0600，仅追加）                     │
                 │                                                                    │
                 │  node scripts/issue-license.js --kid k2027-01 ... --out lic.json   │
                 └──────────────────────────────┬─────────────────────────────────────┘
                                                │ 只传出 license.json（含 kid + 签名）
                                                ▼
                 ┌──────────────── 部署机（无任何私钥） ──────────────────────────────┐
                 │  BUILTIN_PUBLIC_KEYS = [{kid:'k2027-01',hex}, {kid:'k2026-11',hex}] │
                 │  data/license.json  →  verifySignature 按 kid 选钥 → 验签/判档/判期  │
                 │  自检：node scripts/verify-license.js --file data/license.json      │
                 └────────────────────────────────────────────────────────────────────┘
```

三条设计主线：

1. **多公钥 keyring（kid 选钥）**——轮换期新旧钥并存，存量票不断档；
2. **私钥口令加密 + 台账**——私钥泄露面收窄到「口令 + 文件」双要素，签发行为可追溯；
3. **kid 指标不入签名**——保证历史 License（五字段 canonical）100% 向后兼容。

## 三、密钥模型

### 3.1 kid 的语义

- kid 是**密钥标识**，取值 `[A-Za-z0-9._-]{1,32}`（限字符集，防注入与不可见字符进 JSON / 日志）；
- kid **不参与签名**，canonical 仍为 `customer / edition / expires_at / issued_at / license_key` 五字段字母序 JSON；
- 验签规则：
  - License 带 `kid` → **只**用该 kid 对应公钥验签，找不到即 `badkid`（fail-closed，不跨钥兜底）；
  - License 无 `kid` → 遍历全表，任一公钥验过即通过（历史票兼容）；
  - 调用方用 `--pubkey` 显式锁定单一公钥时，忽略 kid（该场景信任源已由参数锁定）。

> 为什么 kid 不签名也安全：篡改 kid 只能导致「选不到钥（badkid）」或「选错钥（badsig）」，结果都是降级，无法提升权限；把它纳入 canonical 反而会让所有历史 License 的签名串失效——收益为零、代价为断档。

### 3.2 公钥表（`edition.js`）

```js
const BUILTIN_PUBLIC_KEYS = [
  { kid: 'k2026-11', hex: 'b680ca65…8100ad30' }, // 现行生产钥；新钥追加在表头
];
const LEGACY_PUBKEY_HEXES = [ /* 已知不安全公钥，命中即启动告警 */ ];
```

- 表序即尝试优先级（仅影响无 kid 的历史票，命中即通过，顺序无功能影响）；
- 现行生产钥 `k2026-11` 与历史 `b680ca65…` 完全一致——**本次升级不改变任何存量票的验签结果**（smoke 守卫 `内置首钥 hex 不得漂移` 硬约束）；
- 已知不安全公钥清单：命中即 `console.warn`（开发测试钥 `1578bab4…`、孤儿钥 `a95707e3…`）。

### 3.3 应急覆盖口（生产禁用）

| 变量 | 语义 | 优先级 |
|---|---|---|
| `LICENSE_PUBKEYS` | JSON 数组 `[{"kid","hex"}]`，整体替换公钥表 | 最高 |
| `LICENSE_PUBKEY_HEX` | 单公钥 hex，等效 `[{kid:'env', hex}]` | 次之 |
| （未设置） | 内置 `BUILTIN_PUBLIC_KEYS` | 默认 |

设置任一变量即启动告警——能改环境变量者本可自签 License，因此该口子只用于签发机轮换过渡与测试，**生产部署机禁止设置**。公钥表内所有 hex 非法时按 `badpubkey` fail-closed，不静默回落内置钥（防「以为换了钥其实没换」）。

## 四、私钥生命周期

### 4.1 生成

```bash
node scripts/issue-license.js \
  --private-key ~/license-signing/prod.key \
  --kid k2027-01 \
  --passphrase "$(openssl rand -base64 24)" \
  --customer "示例客户" --edition professional --days 365 --out /tmp/lic.json
```

- 首次运行自动生成 Ed25519 密钥对：私钥落盘为 **加密 PEM（aes-256-cbc）**，600 权限，目录 700；
- 同时写 `prod.key.kid`（600）记录 kid，后续签发无需重复指定；
- 公钥 hex 与指纹（sha256 前 16 位）打印到 stderr，供维护者追加到 `BUILTIN_PUBLIC_KEYS`；
- **护栏**：私钥路径落在当前 git 仓库内时直接拒绝签发（仅 `~/license-signing` 放行）。

口令来源优先级：`--passphrase` > 环境变量 `LICENSE_KEY_PASSPHRASE`（推荐后者，避免口令进 shell history）。**口令不得与私钥存放在同一介质**。

### 4.2 存储

| 项 | 要求 |
|---|---|
| 存放位置 | 专用签发机（离线或仅内网），目录 `~/license-signing`，700 |
| 文件权限 | 私钥 / `.kid` / 台账均 600 |
| 禁止 | 不提交仓库、不上传服务器、不放云同步盘（iCloud / OneDrive / 坚果云）、不进 Time Machine 默认备份路径 |
| 口令 | 独立保管（密码管理器或纸质封存），与私钥分离 |

### 4.3 备份

- **离线介质**：两份加密私钥文件 + 口令分开封存（双人分别保管），存放点物理隔离；
- **恢复演练**：每半年用备份私钥签一张测试票并用 `verify-license.js --pubkey` 验证署名，确认备份可用（演练票不入台账正式段，标注 `--no-ledger` 或用独立台账）；
- 备份介质同样适用 4.2 的禁止项。

### 4.4 轮换

触发条件（任一）：密钥使用满 24 个月、签发机更换/重装、人员变动、疑似泄露、合规要求。

```bash
# ① 签发机生成新钥（新 kid）
node scripts/issue-license.js --private-key ~/license-signing/prod-2027.key --kid k2027-01 \
  --passphrase "$NEW_PASS" --customer "示例客户" --edition professional --days 365 --out /tmp/probe.json
# ② 新公钥 {kid:'k2027-01', hex} 追加到 BUILTIN_PUBLIC_KEYS 表头
# ③ 发版；部署机升级后新旧票均有效（共存期）
node scripts/verify-license.js --file data/license.json        # 存量票（无 kid / 旧 kid）应仍 ✅
# ④ 存量旧票全部到期（或主动换票）后，从表内移除旧 kid → 再发一版
```

要点：

- **先发版、后停旧钥**：公钥表里新旧并存是轮换不断档的前提；顺序错（先删旧钥再发版）会重演 A1 断档；
- 共存期长度 = 最长存量 License 有效期（通常 12~24 个月），期间两张票都可能出现在部署机；
- 旧钥退役后，旧公钥移入 `LEGACY_PUBKEY_HEXES` 保留告警能力，而不是无声删除。

### 4.5 吊销 / 失陷处置

Ed25519 无 CRL 机制，吊销只能靠「移除公钥 + 换钥」实现，因此处置必须彻底：

1. **立即**：把涉事 kids 从 `BUILTIN_PUBLIC_KEYS` 移除 → 发紧急版；该 kid 签发的全部票即刻失效（部署机升级后）；
2. **同时**：旧公钥移入 `LEGACY_PUBKEY_HEXES`，任何部署机若仍生效该钥即启动告警；
3. **换钥重签**：为受影响客户用新 kid 重签 License，走正常交付流程；
4. **台账比对**：以 `issue-ledger.jsonl` 核对涉事钥期间签发的全部票（客户、日期、编号前缀），确认无遗漏；
5. **若私钥泄露且旧票仍在有效期内**：优先让客户升级到新版本（移除旧钥），单纯「换钥不删旧钥」不构成吊销。

## 五、签发台账

每次签发（`--out` 或 stdout）追加一行 JSONL 到 `~/license-signing/issue-ledger.jsonl`（600，仅追加）：

```json
{"ts":"2026-12-01T04:30:42.818Z","kid":"k-test-01","customer":"测试授权公司","edition":"professional",
 "issued_at":"2026-12-01","expires_at":"2026-12-31","license_key_prefix":"b1cbc254",
 "pubkey_fp":"ee195d3c78059e85","out":"license.json"}
```

字段口径：

| 字段 | 用途 | 敏感性 |
|---|---|---|
| `ts` | 签发时刻（UTC ISO） | 低 |
| `kid` / `pubkey_fp` | 定位「用哪把钥」，失陷时精确圈定影响面 | 低（公钥可公开） |
| `customer` / `edition` / `issued_at` / `expires_at` | 商务对账与授权审计 | 中（客户信息，台账随私钥同级别保管） |
| `license_key_prefix` | 票号前 8 位，与客户手中的 License 对账；**不记完整 key** | 低 |
| `out` | 输出位置（相对台账目录），便于回溯文件 | 低 |

**不落盘**：私钥口令、完整 license_key、私钥内容——台账泄露不等于授权体系失陷。

台账维护：按月归档（`issue-ledger-2026-12.jsonl`），随私钥一起备份；`--no-ledger` 仅在应急场景使用，且需在台账外单独补记。

## 六、操作手册

### 6.1 首次签发

```bash
# ① 生成密钥（加密）+ 签发首张票
node scripts/issue-license.js --private-key ~/license-signing/prod.key --kid k2026-11 \
  --customer "客户全称" --edition enterprise --days 365 --out ./license.json
# ② 自检（部署机侧，用 keyring）
node scripts/verify-license.js --file ./license.json
# ③ 部署：license.json → data/license.json → 重启或 POST /api/edition/reload
```

### 6.2 日常签发（密钥已存在）

```bash
LICENSE_KEY_PASSPHRASE='***' node scripts/issue-license.js \
  --private-key ~/license-signing/prod.key --customer "客户A" --edition professional --days 365 --out ./license-A.json
```

`--kid` 自动取自 `prod.key.kid`；如需覆盖显式传 `--kid`。

### 6.3 部署机自检

```bash
node scripts/verify-license.js --file data/license.json                  # 走内置 keyring
node scripts/verify-license.js --file data/license.json --pubkey <hex>   # 显式单钥（轮换前预验）
node scripts/verify-license.js --file data/license.json                  # 退出码 0=有效 / 1=无效
```

输出示例：

```
验签公钥：k2026-11（b680ca65…8100ad30）｜来源：内置公钥表
✅ 企业版，客户 示例客户，到期 2027-12-01，剩余 365 天，kid：k2026-11
```

### 6.4 故障排查

| 现象 | 原因 | 处置 |
|---|---|---|
| `badkid` | License 的 kid 不在本机公钥表（部署机版本旧 / kid 打错） | 升级到含该公钥的版本，或核对 `BUILTIN_PUBLIC_KEYS` |
| `badsig` | 内容被篡改 / kid 与签名钥错配 / 用了错误的 `--pubkey` | 用签发机重签；核对 kid 与私钥是否配对 |
| `badpubkey` | 公钥 hex 非法 / `LICENSE_PUBKEYS` 坏 JSON / 全非法 | 检查环境变量与内置表；生产机禁止设置覆盖变量 |
| `badformat` | 签名有效但字段形态非法（签发端 bug / 手工重签） | 用官方签发工具重签，勿手改 JSON |
| 签发报「私钥已加密」 | 加密 PEM 未提供口令 | `--passphrase` 或 `LICENSE_KEY_PASSPHRASE` |
| 签发报「私钥路径在仓库内」 | 误把私钥放进项目目录 | 移到 `~/license-signing/`，仓库内永不存私钥 |

## 七、验收对照（AR-4，2026-12-01）

| 验收项 | 结论 | 证据 |
|---|---|---|
| 多公钥 keyring，kid 选钥 | ✅ | `BUILTIN_PUBLIC_KEYS` + `verifySignature`；smoke 新增 3 条守卫 |
| 新旧双钥共存期，存量票不断档 | ✅ | smoke：新票（kid）+ 历史票（无 kid）在同一 keyring 下均 `ok` |
| 未知 kid fail-closed 且独立分类 | ✅ | `badkid` 独立 reason；smoke 断言不误报 `badsig` |
| kid 与签名钥错配不跨钥兜底 | ✅ | smoke：`kid=k-old` + 新钥签名 → `badsig` |
| 历史 License 向后兼容 | ✅ | canonical 保持五字段；生产钥 hex 未漂移（smoke 硬断言） |
| 私钥口令加密 | ✅ | 实测生成 `BEGIN ENCRYPTED PRIVATE KEY`（302 B，600），无口令/错口令均明确失败 |
| 仓库内禁止签发 | ✅ | 实测 `.temp/` 路径被拒 |
| 签发台账 | ✅ | 实测 JSONL 落盘 600，仅记 key 前 8 位与公钥指纹 |
| 签发机不触库 | ✅ | `edition.js` 改懒加载 `dal`；`node -e require(edition)` 实测零建库日志 |
| 部署机自检兼容 | ✅ | `--pubkey` 显式单钥不再被 kid 拦截（实测修复） |

## 八、已知限制

1. **吊销非即时**：移除公钥需部署机升级才生效，无法像 CRL 那样实时推送；应急场景靠「紧急版 + 客户配合升级」。
2. **口令强度依赖操作者**：工具只校验「是否提供口令」，不校验强度；建议 `openssl rand -base64 24` 生成。
3. **台账非防篡改**：本地 JSONL 无签名链，能改 600 文件者本就能改台账；如需强审计，应将台账同步到独立日志系统（后续可评估）。
4. **kid 不覆写历史票**：历史无 kid 的票始终走全表遍历；公钥表规模增长会线性增加验证开销（当前 1~3 把钥，实测可忽略）。
5. **未接入 HSM/KMS**：当前为文件级私钥；若后续要求「私钥永不出硬件」，需改为 PKCS#11 签名适配（签发工具已隔离，改造成本可控）。

---

*本文档随 AR-4 交付；轮换操作以本文 4.4 为准，历史《License 密钥轮换指南》的「改常量重发版」流程已废止。*

> AI生成
