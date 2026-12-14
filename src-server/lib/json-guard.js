// JSON 列治理（P3 审计修复 2026-12-10）
// ---------------------------------------------------------------
// 全库 ~55 个 TEXT 列存 JSON（agents.workflow/tools/mcp_servers、chat_traces.kb_hits 等），
// 此前 JSON.parse 散落各处无统一校验——解析失败静默吞错或产生 undefined 传播。
// 本模块提供两个安全出口：safeJsonParse（解析失败回退默认值）+ safeJsonStringify（序列化失败回退空串），
// 写入前校验 JSON 列合法（防畸形数据落库后读侧崩溃）。
// PG 轨道 JSONB 迁移属 M9 规划（TEXT → JSONB 需建表重建 + 索引重建），本步先做写入侧治理。

/** 安全解析 JSON 列：解析失败回退 fallback（默认 [] 或 {}），不抛错 */
function safeJsonParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

/** 安全序列化对象为 JSON 列：序列化失败回退空串（不落库畸形 JSON） */
function safeJsonStringify(obj) {
  try { return JSON.stringify(obj ?? null); } catch { return ''; }
}

/** 校验写入 JSON 列的值是否合法 JSON（用于写入前拦截） */
function isValidJson(raw) {
  if (raw == null || raw === '') return true; // 空值允许（DEFAULT '[]' / ''）
  try { JSON.parse(raw); return true; } catch { return false; }
}

module.exports = { safeJsonParse, safeJsonStringify, isValidJson };
