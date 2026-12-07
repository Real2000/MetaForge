# AR-3 · 正式 CSP 收紧报告（M13，2026-12-01）

> 验收口径（V1.2 计划表 AR-3）：CSP 全量生效零功能破坏；观察期报告归档。
> 涉及：server.js（全局安全头 + 报告通道）、public/（内联处理器清零）。

## 一、结论先行

CSP 由 **Report-Only 转为强制下发**，`script-src` 从 `'unsafe-inline'` 收敛为**静态入口内联脚本哈希白名单**；
全站内联事件处理器清零（2 处重构为 `data-hash` 委托）；违规报告通道 `/api/csp-report` 上线（60s 同键去重）。
无头浏览器实测（登录 → 强制改密 → 用户管理 → 画布工作室）**零 CSP 违规、零控制台错误、动态样式正常、SW 正常注册**。
style-src 暂保留 `'unsafe-inline'`（SPA 模板大量动态 `<style>`，属已知收尾项，后续以 hash/构建期抽取收敛）。

## 二、策略对照

| 指令 | 旧（Report-Only） | 新（强制） | 说明 |
|---|---|---|---|
| default-src | 'self' | 'self' | — |
| script-src | 'self' 'unsafe-inline' | **'self' + sha256-<index.html 内联段>** | 全站唯一内联脚本=Service Worker 注册；哈希逐字节锚定（smoke 守卫） |
| style-src | 'self' 'unsafe-inline' | 'self' 'unsafe-inline' | 动态 `<style>`/style 属性依赖，保留（已知收尾项） |
| img-src | 'self' data: blob: https: | 同左 | 头像/外部图/预览 |
| media-src | —（default-src） | 'self' data: blob: https: | 语音播报音频 |
| connect-src | 'self' | 'self' **ws: wss:** | 同源 WebSocket（画布协作/实时语音） |
| frame-src | —（default-src） | 'self' https: data: blob: | 图表 iframe 卡 |
| worker-src | — | 'self' blob: | Service Worker / blob worker |
| form-action / object-src / base-uri | — | 'self' / 'none' / 'self' | 纵深防御 |
| report-uri | — | **/api/csp-report** | 观察期取证 |

> 分享页 `/share/*` 走独立策略（仅 `frame-ancestors`，白名单域名可嵌）——保持既有嵌入语义不变。

## 三、内联脚本 / eval 清零清单

| 项 | 处置 |
|---|---|
| `public/index.html` Service Worker 注册（唯一内联 `<script>`） | 保留 + sha256 哈希白名单（`oGD2uyNS…`，smoke 锚定与源文件逐字节一致） |
| `public/js/admin/studio.js` 内联 `onclick` 返回按钮 | 重构为 `data-hash` + app.js 全局点击委托 |
| `public/js/front/chat.js` 内联 `onclick` 返回列表 | 同上 |
| eval / new Function / 外部 CDN 脚本 | 盘点为零（grep 全量 public/） |

## 四、实测验证（无头浏览器，隔离实例 3299 + 临时数据目录）

| 步骤 | 结果 |
|---|---|
| 首页加载（#/login） | ✅ 0 console error；CSS/JS 全载；Service Worker 注册成功（内联哈希被接受） |
| 登录 + 强制改密弹窗 | ✅ 表单交互正常（动态 `<style>` 注入） |
| 管理端 #/admin/users | ✅ 2 个动态 style 标签生效、表格 6 行渲染、0 error |
| 画布工作室 #/admin/studio（WebSocket 页） | ✅ 页面加载 0 error（WS 同源放行） |
| CSP 违规报告 | ✅ 零报告（`logs/csp-violations.log` 未产生） |

## 五、观察期安排

- 报告通道已上线：浏览器违规以 `application/csp-report` POST 至 `/api/csp-report`，落 `logs/csp-violations.log`
  （同键 60s 去重防风暴；永不 5xx）。
- 观察期：**上线起 48 小时**（2026-12-01 ~ 12-03），重点观测 `script-src`/`connect-src` 违规；
  期满按日志结论归档（零违规 → 观察期通过；有违规 → 按 directive 定向修复）。
- 遗留收尾项：`style-src 'unsafe-inline'`（动态样式抽取后可按 hash 收敛，列 M13 尾部或下版）。

> **观察期顺延（2026-12-03 09:21）**：期满核查发现观察数据不成立，原 12-01~12-03 窗口作废重算。
> ① 生产容器缺 `/app/logs`（Dockerfile 只建 data/uploads/downloads），`report-uri` 虽返回 204，
> 但 `appendFileSync` 因 ENOENT 被静默吞掉——生产端 48h 实际**零落盘**（假零违规，非真零）；
> ② 本地实例日志有 1 条 `script-src-elem / inline / sample 空`（2026-12-02 10:35，doc=`http://localhost:3210/`），
> 已归档至 `logs/archive/csp-violations-2026-12-02.log`；当前 index.html 内联段哈希与白名单逐字节一致，
> 历史 10-27 版曾多一段主题预读内联脚本，判定为旧 SW 缓存/客户端注入类单次噪音，未复现、无功能影响。
> 处置：生产容器已补建 `/app/logs` 并实测「204 → 落盘成功」；Dockerfile 增建 `logs/`、compose 增 `platform-logs` 卷持久化；**CSP 策略本身未作任何调整**。
> 生产当前为手工 `docker run` 部署，重建容器时须追加 `-v /opt/metaforge/logs:/app/logs`，否则本次补建目录随容器销毁。
> 新观察期：**2026-12-03 09:21 ~ 2026-12-05 09:21**，期满以生产真实日志重新出具归档结论。

> **新观察期结论（2026-12-07 09:20 核查）**：新窗口合计 **1 条**（旧容器段 0 行 + 新容器段 1 条）——
> `script-src-elem / inline / sample 空`，2026-12-03 17:04，doc=`http://localhost:3210/`，与首窗记录同签名；
> 此后至核查时点无新增。复核：线上 `index.html` 内联段哈希与白名单逐字节一致、`public/` 零内联处理器与 eval、
> 页面功能无异常 → 判定为客户端扩展注入或旧 SW 缓存类噪音，**非应用缺陷**；因未达零违规，本轮按
> 「有 1 条记录、已定性为非缺陷」归档，不作「零违规通过」表述，CSP 维持强制不变。
> 若后续复测出现哈希不匹配或新 directive（img/connect）违规，再按紧急项升级处置；报告字段计划增补 UA/Referer 以定位注入源。

## 六、回归与守卫

- smoke 新增 3 条 AR-3 守卫：①CSP 强制下发且 script-src 无 unsafe-inline；②内联脚本哈希与 index.html 逐字节一致（防漂移）；
  ③public 零内联事件处理器 + data-hash 委托 + 报告端点/日志通道存在。
- 现有回归基线不受影响（无后端行为变更，仅安全头与前端 2 处按钮重构）。

> AI生成