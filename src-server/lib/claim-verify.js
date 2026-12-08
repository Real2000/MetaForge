/**
 * 本地操作成功声称核实器（2026-12-07，会话 33 生产实锤）
 *
 * 背景：用户「把这个文件夹重命名为“test”」——模型未发起任何工具调用
 * （localbridge_tasks / tool_approvals 零记录，回复同秒完成），却回复
 * 「已成功将桌面上的“新文件夹”重命名为“test”」。属模型行为层缺陷
 * （Qwen3-VL 对「严禁未调用工具就声称已完成」的执行力不稳），无法从
 * 根上治愈，本模块在管线末端（chat.js /stream 落库与 done 事件前）做
 * 确定性兜底：命中即在回复末尾追加核实提示并推 notice，把可疑的
 * 「未执行却称成功」如实告知用户，防其误导（用户以电脑实际状态为准）。
 *
 * 判定三闸门（同时满足才报警——单条件误伤率高，宁可漏报不可误伤）：
 *   ① toolResultOk：本轮 toolTrace 无任何「执行成功」的工具结果
 *      （零调用，或全部返回失败/拦截类文本——模型被拒后编成功同样要抓）；
 *   ② userImperative：用户消息含执行意图（把/帮我/给我/请/创建/重命名/
 *      移动/打开/删除等动词），且不是状态询问（了吗/吗/有没有/是否）；
 *   ③ successClaim：回复文本含成功声称标记（已成功/已经成功/操作已完成/
 *      成功+创建|新建|重命名|移动|打开）。
 *
 * 如实声明的局限：②③是启发式文本判定，模型换措辞（「现在是 test 了」）
 * 可能漏网；本守卫是兜底而非绝对，不是谎言情报的完备检测器。最终事实
 * 以电脑实际状态为准——核实文案里已向用户言明。
 */
'use strict';

/** 用户消息的执行意图（中文祈使/委托语）。命中即视为「请求做操作」。
 *  2026-12-08 会话38 实锤补充生成类动词：「再生成一版到桌面」无 帮我/请/创建 等旧词导致漏判——
 *  模型编造「已成功生成新版PPT」却过不了门②。追加 生成一(份/个/版/张)/导出/做一/来一/出一 家族。 */
const IMPERATIVE_RE = /(帮我|给我|麻烦|请你|请把|来一(个|份|版|张)|帮(我|他)?(把|将)|创建|新建|建(一个|个)|重命名|改名|移动|剪切|打开|启动|删除|清空|生成一(份|个|版|张)|导出|做一(个|份|版|张)|出一(个|份|版|张))/;

/** 纯状态询问（了吗/吗/有没有/查一下）——是回答疑问不是委托操作，不报警。
 *  2026-12-08：新增生成类动词后须同步收窄——「怎么生成一份PPT？」属求教非委托，不得触发。 */
const STATUS_QUERY_RE = /(了吗|吗\s*[？?。!?！]?\s*$|吗"|有没有|是否|查一下|看看|什么情况|怎么样了|怎么|如何)/;

/** 回复文本中的成功声称标记 */
const CLAIM_RE = /(已成功|已经成功|已为你(创建|新建|重命名|改名|移动|打开|删除)|操作(已)?完成|(成功)(创建|新建|重命名|改名为|移动|打开|建成))/;

/** 工具结果里的失败/拦截特征（命中即该次调用未真实执行；含旧「工具执行失败」前缀） */
const TOOL_FAIL_RE = /(工具执行失败|❌|⛔|不支持的操作|未获得用户授权|请向用户转述|设备.*离线|还没有配对|超时|exception|error)/i;

/**
 * 判定一轮对话是否为「未执行却声称成功」。
 * @param {{userText: string, assistantText: string, toolTrace: Array<{name:string, result?:string}>}} turn
 * @returns {{fabricated: boolean, reason: string, hint: string}}
 *   fabricated=true 时 hint 为追加到回复末尾的人话核实提示（含安全边界与下一步指引）
 */
function verifyLocalClaim({ userText, assistantText, toolTrace } = {}) {
  const user = String(userText || '');
  const text = String(assistantText || '');
  const trace = Array.isArray(toolTrace) ? toolTrace : [];

  // ① 本轮无任何成功执行的工具结果
  const anyToolOk = trace.length > 0 && trace.some(t => {
    const r = String(t?.result ?? '');
    return r && !TOOL_FAIL_RE.test(r);
  });
  // ② 用户消息是执行委托而非状态询问
  const imperative = IMPERATIVE_RE.test(user) && !STATUS_QUERY_RE.test(user);
  // ③ 回复声称成功
  const claimed = CLAIM_RE.test(text);

  const fabricated = !anyToolOk && imperative && claimed;
  // 可观测性（2026-12-07 17:39 事故反查教训）：管线接线曾疑失效——本日志让核实器在对话管线中的
  // 实际入参/三闸门判定随时可从 docker logs 复核，不再依赖间接推断。AGENT_CLAIM_VERIFY_DEBUG=0 可关。
  if (process.env.AGENT_CLAIM_VERIFY_DEBUG !== '0') {
    try { console.log(`[claim-verify] fabricated=${fabricated} toolOk=${anyToolOk} imperative=${imperative} claimed=${claimed} traceLen=${trace.length} user="${user.slice(0, 30)}"`); } catch { /* 日志失败不影响判定 */ }
  }
  return {
    fabricated,
    reason: fabricated
      ? `无工具成功记录(${trace.length} 次调用全未达成) × 执行意图 × 成功声称——未执行却声称完成`
      : '经核实未命中（或存在成功工具结果/非委托语气/无成功声称）',
    hint: fabricated
      ? '\n\n---\n⚠️ **系统核实**：以上“已完成/已成功”表述**未经工具实际执行**——本回合没有任何成功的工具调用记录（模型可能跳过了工具调用直接编造了结果）。请以电脑桌面实际状态为准；如需执行，请回复「重试」，我会真实调用工具完成操作。'
      : '',
  };
}

module.exports = { verifyLocalClaim };
