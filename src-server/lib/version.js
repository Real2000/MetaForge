/**
 * 版本号单一来源（BE-B4 / M2 批次3，2026-11-22）
 *
 * 平台对外暴露的一切版本标识（A2A Agent Card、OpenAPI info.version、CLI、文档页）
 * 均从此处读取，杜绝多处硬编码漂移。改版本只动本文件。
 */
const PLATFORM_VERSION = 'V1.0'; // 平台产品版本（人类可读；软著首次登记口径，与鉴别材料页眉一致）
const API_VERSION = '1.0.0';      // 对外 REST API 契约版本（OpenAPI info.version）
const OPENAPI_VERSION = '3.1.0';  // OpenAPI 规范版本
const SDK_VERSION = '1.0.0';      // 官方 SDK 版本
// V3 商业化（2026-12-03）：当前版本发布日期——买断 License 的升级资格判定基准
// （maintenance_until >= RELEASE_DATE 才允许升级到本版本；发新版本时必须同步更新此日期）
const RELEASE_DATE = '2026-12-03';

module.exports = { PLATFORM_VERSION, API_VERSION, OPENAPI_VERSION, SDK_VERSION, RELEASE_DATE };
