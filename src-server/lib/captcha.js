// 图形验证码（2026-12-10 P0 安全增强，对标 KYMO）
// ---------------------------------------------------------------
// 零依赖 SVG 验证码：4 位随机字母数字，SVG 内绘制带干扰线/点的图片。
// 内存存储（Map + 5 分钟过期），单进程足够（生产 ECS 单实例）。
// 防暴力破解纵深：与失败锁定互补——锁定防已知账号爆破，验证码防撞库/自动化。

const crypto = require('crypto');
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混淆 0/O/1/I/l
const SESSION = new Map(); // captcha_id → { answer, expires }
const TTL_MS = 5 * 60 * 1000;

function randInt(n) { return Math.floor(Math.random() * n); }

/** 生成验证码：返回 { id, svg } */
function generate() {
  let code = '';
  for (let i = 0; i < 4; i++) code += CHARS[randInt(CHARS.length)];
  const id = crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + randInt(999999);
  SESSION.set(id, { answer: code, expires: Date.now() + TTL_MS });
  // 清理过期项（每生成清一次，防止 Map 无限增长）
  if (SESSION.size > 1000) {
  const now = Date.now();
  for (const [k, v] of SESSION) if (v.expires < now) SESSION.delete(k);
  }
  const svg = renderSvg(code);
  return { id, svg };
}

/** SVG 绘制：4 字符 + 干扰线 + 干扰点 */
function renderSvg(code) {
  const W = 120, H = 40;
  let lines = '', dots = '';
  for (let i = 0; i < 5; i++) {
    const x1 = randInt(W), y1 = randInt(H), x2 = randInt(W), y2 = randInt(H);
    const c = `rgb(${randInt(180)},${randInt(180)},${randInt(180)})`;
    lines += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="1" opacity="0.4"/>`;
  }
  for (let i = 0; i < 20; i++) {
    const cx = randInt(W), cy = randInt(H), r = randInt(3) + 1;
    const c = `rgb(${randInt(180)},${randInt(180)},${randInt(180)})`;
    dots += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}" opacity="0.3"/>`;
  }
  let chars = '';
  for (let i = 0; i < code.length; i++) {
    const x = 15 + i * 25 + randInt(8) - 4;
    const y = 28 + randInt(8) - 4;
    const rot = randInt(30) - 15;
    const size = 22 + randInt(6);
    const c = `rgb(${randInt(100)},${randInt(100)},${randInt(150)})`;
    chars += `<text x="${x}" y="${y}" font-size="${size}" font-family="monospace" font-weight="bold" fill="${c}" transform="rotate(${rot} ${x} ${y})">${code[i]}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#f0f4ff"/>${lines}${dots}${chars}</svg>`;
}

/** 校验验证码（一次性：校验后立即删除，防重放） */
function verify(captchaId, answer) {
  const rec = SESSION.get(captchaId);
  if (!rec) return false;
  SESSION.delete(captchaId); // 一次性
  if (Date.now() > rec.expires) return false;
  return String(answer || '').trim().toUpperCase() === rec.answer;
}

module.exports = { generate, verify };
