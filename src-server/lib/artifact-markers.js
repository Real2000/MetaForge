/**
 * 产物标记修复器（2026-12-08 会话 36 实锤）
 *
 * 背景：export_word/db_chart 等云端产物工具返回 `[WORD:url|文件名]` 形态的方括号
 * 标记，前端 chat-component.js 据此渲染下载卡/图表卡。实测模型会无视「原样保留」
 * 指令，把标记改写成 markdown 链接（本例：`[空文档.docx](WORD:/uploads/exports/…)`），
 * 前端正则 `\[(?:WORD|CHART|PPT|AUDIO)…\]` 不再命中 → 下载卡消失，用户视角
 * 「做了没结果」。本模块在管线末端（done 前）做确定性归一化：凡模型改坏的
 * markdown 链接形态一律修回方括号标记——与 claim-verify 同一哲学：行为引导，
 * 不信任；确定性兜底，必生效。
 *
 * 覆盖形态：`[显示文本](KIND:url)` → KIND∈{WORD,EXCEL,CHART,AUDIO,PPT}
 *   WORD/CHART → `[KIND:url|显示文本]`；AUDIO → `[AUDIO:url]`；
 *   PPT 标记含页数（[PPT:url|名|页]），链接形态丢页数——显示文本能解析出数字
 *   用之，否则回退 1（卡片可用性优先于页数精确）。
 * 普通链接（http/https/相对路径）不受影响；已是正格方括号标记的原样通过。
 */
'use strict';

const BROKEN_MARKER_LINK = /\[([^\[\]]+)\]\((WORD|EXCEL|CHART|PPT|AUDIO):(\/[^\(\)\s]+)\)/g;

/** 修复回复文本中被模型改坏的产物标记（幂等：正格标记不会被再次匹配） */
function repairArtifactMarkers(text) {
  return String(text || '').replace(BROKEN_MARKER_LINK, (all, label, kind, url) => {
    const name = String(label).trim() || '文档';
    if (kind === 'AUDIO') return `[AUDIO:${url}]`;
    if (kind === 'PPT') {
      const pages = (String(label).match(/(\d+)\s*页?/) || [])[1] || '1';
      return `[PPT:${url}|${name}|${pages}]`;
    }
    return `[${kind}:${url}|${name}]`;
  });
}

module.exports = { repairArtifactMarkers };
