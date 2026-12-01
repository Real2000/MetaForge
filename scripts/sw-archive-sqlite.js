'use strict';
/**
 * SW-4 sqlite 归档下线（M10，2026-12-01）：观测期满后把 sqlite 主库与 S2 快照移入归档区
 *
 * 用法：node scripts/sw-archive-sqlite.js [--min-days=7] [--dry]
 *
 * 四道守卫（任一不过即退出码 2 并说明——宁可不动也不误归档）：
 *   1) db.env 存在且 AGENT_DB_DRIVER=pg（当前生产确在 PG 模式）；
 *   2) 服务 health OK（PG 模式运行中）；
 *   3) 观测期时长：db.env 创建时间距今 ≥ --min-days（默认 7 天，D-5/SW-3 口径）；
 *   4) 无人持有 sqlite 句柄（已切 PG，正常无进程打开；防意外粘滞）。
 *
 * 动作（全部移动，非删除——归档区保留完整回退能力）：
 *   data/platform.db            → data/archive/sqlite-main-<ts>.db
 *   data/platform.db.bak-S2快照  → data/archive/sqlite-snapshot-<原名>
 *   data/platform.db-shm/-wal   → data/archive/（如存在）
 *   产 sha256 清单 data/archive/CHECKSUMS-SW4-<ts>.txt + 归档记录行
 * 幂等：data/platform.db 不存在（已归档）→ 退出码 0 报 already。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const ARCHIVE = path.join(DATA, 'archive');
const ARG = process.argv.slice(2);
const DRY = ARG.includes('--dry');
const MIN_DAYS = Number((ARG.find(a => a.startsWith('--min-days=')) || '').split('=')[1]) || 7;

function fail(code, msg) { console.error(`[sw4] ${msg}`); process.exit(code); }
function ok(msg) { console.log(`[sw4] ${msg}`); }

function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function main() {
  // ---- 守卫 1：PG 模式 ----
  const envPath = path.join(ROOT, 'db.env');
  if (!fs.existsSync(envPath)) fail(2, '守卫1不过：db.env 不存在（当前非 PG 切换态，不应归档）');
  const env = fs.readFileSync(envPath, 'utf8');
  if (!/^AGENT_DB_DRIVER=pg$/m.test(env)) fail(2, '守卫1不过：db.env 非 pg 驱动');

  // ---- 守卫 3：观测期时长（db.env mtime 起）----
  const envAgeDays = (Date.now() - fs.statSync(envPath).mtimeMs) / 86400000;
  if (envAgeDays < MIN_DAYS) fail(2, `守卫3不过：切换至今仅 ${envAgeDays.toFixed(1)} 天 < ${MIN_DAYS} 天观测期（SW-3 未满）`);

  // ---- 幂等出口 ----
  const mainDb = path.join(DATA, 'platform.db');
  if (!fs.existsSync(mainDb)) { ok('sqlite 主库已不在 data/（已归档），nothing to do'); return; }

  // ---- 守卫 2：服务 health（PG 模式运行中）----
  try {
    execFileSync('curl', ['-sf', '-m', '5', 'http://localhost:3210/api/health'], { stdio: 'pipe' });
  } catch { fail(2, '守卫2不过：服务 health 不可达——观测期异常，禁止归档（请人工介入）'); }

  // ---- 守卫 4：无进程持有 sqlite 句柄 ----
  try {
    const out = execFileSync('lsof', ['-t', mainDb], { stdio: 'pipe', encoding: 'utf8' }).trim();
    if (out) fail(2, `守卫4不过：进程 ${out} 正持有 sqlite 句柄`);
  } catch (e) {
    if (e.status !== 1) fail(2, '守卫4执行异常（lsof）：' + e.message); // 退出码 1 = 无持有者，通过
  }

  // ---- 收集归档对象 ----
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '');
  const moves = [];
  const snapshots = fs.readdirSync(DATA).filter(f => /^platform\.db\.bak-/.test(f));
  moves.push({ from: mainDb, to: path.join(ARCHIVE, `sqlite-main-${stamp}.db`) });
  for (const s of snapshots) moves.push({ from: path.join(DATA, s), to: path.join(ARCHIVE, `sqlite-snapshot-${s}`) });
  for (const ext of ['-shm', '-wal']) {
    const f = mainDb + ext;
    if (fs.existsSync(f)) moves.push({ from: f, to: path.join(ARCHIVE, `sqlite-main-${stamp}.db${ext}`) });
  }

  const manifest = [`# SW-4 sqlite 归档清单（${new Date().toISOString()}）`, `# 观测期 ${envAgeDays.toFixed(1)} 天（≥ ${MIN_DAYS}）；驱动=pg；归档=移动非删除`, ''];
  if (DRY) {
    for (const m of moves) console.log(`[sw4][dry] ${m.from} → ${m.to}`);
    ok(`[dry] 共 ${moves.length} 项待移动；不落盘`); return;
  }

  fs.mkdirSync(ARCHIVE, { recursive: true });
  for (const m of moves) {
    const size = fs.statSync(m.from).size;
    const sum = sha256(m.from);
    fs.renameSync(m.from, m.to);
    manifest.push(`${sum}  ${path.basename(m.to)}  (${size} bytes)  ← ${path.basename(m.from)}`);
    ok(`已归档 ${path.basename(m.from)} → ${path.basename(m.to)}（${(size / 1024 / 1024).toFixed(1)}MB）`);
  }
  // 单库状态确认：data/ 下已无 platform.db*
  const residual = fs.readdirSync(DATA).filter(f => /^platform\.db/.test(f));
  if (residual.length) fail(3, `归档后 data/ 仍有残留：${residual.join(', ')}——请人工核查`);
  const cmpPath = path.join(ARCHIVE, `CHECKSUMS-SW4-${stamp}.txt`);
  fs.writeFileSync(cmpPath, manifest.join('\n') + '\n');
  ok(`校验和清单 → ${cmpPath}`);
  ok('SW-4 完成：单库状态确认（生产唯一数据库 = PG metaforge；sqlite 全量归档于 data/archive/）');
}

main();