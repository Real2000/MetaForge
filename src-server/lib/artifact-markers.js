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

// 2026-12-08 会话38 第六轮实锤：模型把 [PPT:url|名|页] 改写成普通 markdown 链接且**丢掉 KIND
// 前缀**（[名](/uploads/ppt/xxx.pptx)）——上述正则不命中，下载卡同样消失。按产物目录+扩展名
// 确定性推断 KIND 修回（/uploads/ppt/*.pptx→PPT、exports/*.docx→WORD、exports/*.xlsx→EXCEL）；
// PPT 页数丢失回退 1（与链接形态回退一致：卡片可用性优先于页数精确）。
const PLAIN_EXPORT_LINK = /\[([^\[\]]+)\]\((\/uploads\/(?:ppt\/[\w.%\u4e00-\u9fa5-]+\.pptx|exports\/[\w.%\u4e00-\u9fa5-]+\.(?:docx|xlsx)))\)/g;

/** 修复回复文本中被模型改坏的产物标记（幂等：正格标记不会被再次匹配） */
function repairArtifactMarkers(text) {
  let out = String(text || '').replace(BROKEN_MARKER_LINK, (all, label, kind, url) => {
    const name = String(label).trim() || '文档';
    if (kind === 'AUDIO') return `[AUDIO:${url}]`;
    if (kind === 'PPT') {
      const pages = (String(label).match(/(\d+)\s*页?/) || [])[1] || '1';
      return `[PPT:${url}|${name}|${pages}]`;
    }
    return `[${kind}:${url}|${name}]`;
  });
  // 第二遍：KIND 前缀被整个丢掉的普通产物链接（按目录+扩展名推断修回；普通链接不受影响）
  return out.replace(PLAIN_EXPORT_LINK, (all, label, url) => {
    const name = String(label).trim() || '文件';
    if (/\.pptx$/i.test(url)) return `[PPT:${url}|${name}|1]`;
    if (/\.xlsx$/i.test(url)) return `[EXCEL:${url}|${name}]`;
    return `[WORD:${url}|${name}]`;
  });
}

module.exports = { repairArtifactMarkers };
