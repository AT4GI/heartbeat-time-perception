// 作品2「ふたつの心拍」
// はじめから胸の振動（偽心拍）を、本来の心拍と同じテンポで出す。本来の心拍の色が画面の四方からあふれ出す。
// baseline 秒たつと、偽心拍が ramp 秒かけて少しずつ速くなり（既定 +10%）、反対の色の絵具が画面の真ん中に
// ぽつんと現れて、だんだん青くなる。本来の心拍が偽心拍に近づくほど、本来の心拍の色が偽心拍の色に近づき、
// 真ん中の絵具が広がって、ふたつが混ざっていく。終わると、心拍の移り変わりをグラフで見せる。
//
// URL オプション（例: mix/?simulate&target=-0.1&seconds=180）
//   simulate          センサーなし（模擬心拍。見え方の確認用に、模擬心拍がゆっくり偽心拍へ引き寄せられる。simpull=0 で止める）
//   target=0.1        偽心拍がたどり着くテンポ（はじめに測った心拍＝基準からのずれ。-0.1 なら遅くする）
//   baseline=30       偽心拍が本来の心拍と同じテンポで続く秒数（この間の心拍の平均を基準にする）
//   ramp=30           偽心拍が target まで変わるのにかける秒数
//   seconds=180       全体の秒数
//   thick             はじめの版のどろどろの絵具にする（既定は血液のようなさらさらの液）
//   novib  nolog  info  振動なし／記録なし／数値を表示した状態で開く
//   flow=60  pulse=260  本来の心拍が流れ込む強さ（拍の間／拍ごと）
//   speedgain=3       液体の流れの速さを、心拍の速さにどれだけ強く合わせるか（振動が基準の +10% なら流れは +30%）。0 で一定
//   speedsrc=fake     流れの速さを決める心拍（fake＝胸の振動のテンポ〈既定〉、real＝本来の心拍）
//   autostart         準備の画面を飛ばしてすぐ始める（simulate かつ novib のときだけ。動作確認用）
//
// キー：Esc＝やめる、D＝数値の表示、F＝全画面
import { HeartRate, HeartbeatSynth, CsvLog, params } from '../common/heart.js';
import { Fluid } from './fluid.js';

const P = params();
const SIMULATE = P.has('simulate');
const TARGET = P.num('target', 0.10);
const BASELINE_SEC = P.num('baseline', 30);
const RAMP_SEC = P.num('ramp', 30);
const LIMIT = P.num('seconds', 180);
const NOVIB = P.has('novib');
const NOLOG = P.has('nolog');
const SIMPULL = SIMULATE && P.num('simpull', 1) !== 0;
const FLOW = P.num('flow', 60);
const PULSE = P.num('pulse', 260);
const AUTOSTART = P.has('autostart') && SIMULATE && NOVIB;
const SPEED_GAIN = P.num('speedgain', 3);
const SPEED_SRC = P.str('speedsrc', 'fake');   // 2026-12-08 本人決定：振動（パルスを出す側）に合わせる

// ------------------------------------------------------------ 色
// 本来の心拍は金色、偽心拍は離れていくほど反対の青緑。本来の心拍が偽心拍に近いほど、金色が偽心拍の色に近づく。
// 赤は血を連想させるので使わない（2026-12-08、本人）。色の補間は OKLCh で色相を回すので、金→緑→青緑と、
// 絵具の黄と青を混ぜたときのように緑を通る（灰色ににごらない）
const REAL_COL = [0.96, 0.70, 0.16];
const FAKE_COL = [0.02, 0.58, 0.82];
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toOklab([r, g, b]) {
  [r, g, b] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromOklab([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
        s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
               -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return rgb.map((c) => Math.min(1, Math.max(0, srgb(Math.max(0, c)))));
}
const REAL_LAB = toOklab(REAL_COL), FAKE_LAB = toOklab(FAKE_COL);
function mixLab(A, B, k) {
  const [L1, C1, h1] = [A[0], Math.hypot(A[1], A[2]), Math.atan2(A[2], A[1])];
  const [L2, C2, h2] = [B[0], Math.hypot(B[1], B[2]), Math.atan2(B[2], B[1])];
  let dh = h2 - h1;
  if (dh > Math.PI) dh -= 2 * Math.PI; else if (dh < -Math.PI) dh += 2 * Math.PI;
  const L = L1 + (L2 - L1) * k, C = C1 + (C2 - C1) * k, h = h1 + dh * k;
  return [L, C * Math.cos(h), C * Math.sin(h)];
}
const lerp = (a, b, k) => a + (b - a) * k;
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// ------------------------------------------------------------ 部品
const $ = (id) => document.getElementById(id);
const statusEl = $('status'), infoEl = $('info');
let statusTimer;
function showStatus(text) {
  statusEl.textContent = text;
  statusEl.classList.add('show');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => statusEl.classList.remove('show'), 5000);
}

let fluid;
try {
  fluid = new Fluid($('c'));
  if (P.has('thick')) Object.assign(fluid.cfg, Fluid.THICK);
} catch (e) {
  document.body.innerHTML = `<p style="color:#eee;padding:2em;font:16px system-ui">この環境では表示できません：${e.message}</p>`;
  throw e;
}

// phase: setup（準備）→ sync（偽心拍＝本来の心拍）→ ramp（偽心拍が少しずつ変わる）→ hold（変わり終えて保つ）→ done
const FRESH = () => ({ t: 0, baseSum: 0, baseN: 0, baseline: null, fake: null, fake0: null, depart: 0,
                       close: 0, closeSmooth: 0, speed: 1, hist: [], lastHist: -1 });
const s = { phase: 'setup', playing: false, ...FRESH() };
const hr = new HeartRate({ simulate: SIMULATE, onStatus: (t) => { if (s.playing) showStatus(t); } });
const synth = new HeartbeatSynth();
let log = null, lastLogged = -1, showInfo = P.has('info');
if (showInfo) infoEl.style.display = 'block';
if (SIMPULL) hr.simPull = () => (s.phase === 'ramp' || s.phase === 'hold' ? s.fake : hr.simBpm);

// ------------------------------------------------------------ 準備の画面
let vibOk = NOVIB, connecting = false;
if (NOVIB) $('stepVib').hidden = true;

$('vibTest').onclick = async () => {
  await synth.init();
  synth.start(72 / 60);
  $('vibState').textContent = '振動しています…';
  $('vibState').className = 'state';
  setTimeout(() => {
    synth.stop();
    $('vibAsk').hidden = false;
    $('vibState').textContent = '';
  }, 3500);
};
$('vibYes').onclick = () => {
  vibOk = true;
  $('vibAsk').hidden = true; $('vibHint').hidden = true;
  $('vibState').textContent = '✓ 振動を確かめました';
  $('vibState').className = 'state good';
  $('stepVib').classList.add('ok');
  $('vibTest').textContent = 'もう一度試す';
};
$('vibNo').onclick = () => {
  vibOk = false;
  $('vibAsk').hidden = true; $('vibHint').hidden = false;
  $('vibState').textContent = '次を確かめて、もう一度試してください';
  $('vibState').className = 'state warn';
  $('stepVib').classList.remove('ok');
  $('vibTest').textContent = 'もう一度試す';
};

$('hrConnect').onclick = async () => {
  if (connecting) return;
  connecting = true;
  updateSetup();
  const ok = await hr.connect();
  connecting = false;
  if (!ok) { $('hrHint').hidden = false; $('hrHint').textContent = hr.statusText; }
  else $('hrHint').hidden = true;
  updateSetup();
};

function hrView() {
  const now = performance.now();
  if (SIMULATE) return { cls: 'good', text: `✓ 模擬心拍で試しています`, ok: true, heart: true };
  if (connecting) return { cls: '', text: '一覧から HW706 を選んでください…（選ぶとつなぎます）', ok: false };
  if (hr.reconnecting) return { cls: 'warn', text: '接続が切れたので、つなぎ直しています…', ok: false };
  if (!hr.connected) {
    return hr.everConnected
      ? { cls: 'warn', text: '接続が切れました。もう一度「接続する」を押してください', ok: false }
      : { cls: '', text: 'まだつながっていません', ok: false };
  }
  if (hr.receiving()) return { cls: 'good', text: '✓ つながっています', ok: true, heart: true };
  if (now - hr.lastRaw < 4000)
    return { cls: 'warn', text: 'つながっていますが、心拍を測れていません。腕に肌がぴったり触れるように着け直してください', ok: false };
  if (now - hr.connectedAt < 10000) return { cls: '', text: 'つながりました。心拍が届くのを待っています…', ok: false };
  return { cls: 'warn', text: '心拍が届きません。HW706 の画面に心拍が出ているか確かめてください', ok: false };
}

// 心拍の受け取りの様子（途切れの原因を見分けるため）
function diagText() {
  const d = hr.diag(), f = (x) => (isNaN(x) ? '—' : x.toFixed(1));
  return `受け取り ${d.raw} 回（うち 0 などの読めない値 ${d.invalid} 回）・接続が切れた回数 ${d.disconnects}\n` +
         `届く間隔：平均 ${f(d.avg)} 秒・最長 ${f(d.max)} 秒（直近1分）・最後に届いてから ${f(d.since)} 秒`;
}

function updateSetup() {
  if (s.phase !== 'setup') return;
  const v = hrView();
  const el = $('hrState');
  el.className = `state ${v.cls}`;
  el.innerHTML = v.heart
    ? `${v.text}　<span class="heart beat" style="--period:${(60 / hr.current()).toFixed(2)}s">♥</span><span class="bpm">${Math.round(hr.current())} BPM</span>`
    : v.text;
  $('stepHr').classList.toggle('ok', v.ok);
  if (!SIMULATE && hr.everConnected) { $('hrDiag').hidden = false; $('hrDiag').textContent = diagText(); }
  $('hrConnect').textContent = hr.connected ? 'つなぎ直す' : '接続する';
  $('hrConnect').disabled = connecting || SIMULATE;
  $('startBtn').disabled = !v.ok;
  $('goNote').textContent = !v.ok ? '心拍計がつながると押せます'
    : !vibOk ? '振動の確認がまだです（確かめずに始めることもできます）' : '';
}
setInterval(updateSetup, 300);
updateSetup();

$('startBtn').onclick = () => begin();
$('againBtn').onclick = () => begin();
$('backBtn').onclick = () => {
  s.phase = 'setup';
  $('end').classList.add('hidden');
  $('setup').classList.remove('hidden');
  updateSetup();
};

// ------------------------------------------------------------ 進行
async function begin() {
  if (!NOVIB) await synth.init();
  fluid.clear();
  pulses.length = 0;
  Object.assign(s, { phase: 'sync', playing: true, ...FRESH() });
  s.fake = hr.current();
  if (!NOVIB) synth.start(s.fake / 60);
  $('setup').classList.add('hidden');
  $('end').classList.add('hidden');
  document.body.classList.add('playing');
  if (!NOLOG) {
    log = new CsvLog(`mix${SIMULATE ? '_simulate' : ''}`,
      ['t_sec', 'phase', 'real_bpm', 'fake_bpm', 'baseline_bpm', 'closeness', 'flow_speed', 'target', 'sensor_receiving']);
    lastLogged = -1;
  }
}

function startRamp() {
  s.baseline = s.baseSum / Math.max(0.001, s.baseN);
  s.fake0 = s.fake;          // ここから少しずつ基準 ×(1+target) へ
  s.phase = 'ramp';
}

function finish(early) {
  if (!s.playing) return;
  s.playing = false;
  s.phase = 'done';
  synth.stop();
  if (log) { log.download(); log = null; }
  document.body.classList.remove('playing');
  $('endNote').textContent = summary() + (early ? '（途中でやめました）' : '');
  setTimeout(() => {
    if (s.phase !== 'done') return;
    $('end').classList.remove('hidden');
    drawChart();
  }, early ? 300 : 4000);
}

// ------------------------------------------------------------ おわりの画面：心拍の移り変わり
const avg = (rows) => (rows.length ? rows.reduce((a, r) => a + r[1], 0) / rows.length : NaN);
function summary() {
  const h = s.hist.filter((r) => r[3]);
  if (h.length < 4) return '心拍の記録が足りません。';
  const first = avg(h.filter((r) => r[0] < BASELINE_SEC));
  const endT = h[h.length - 1][0];
  const last = avg(h.filter((r) => r[0] > endT - 30 && r[0] >= BASELINE_SEC));
  const f = (x) => x.toFixed(1);
  if (isNaN(last)) return `はじめの心拍の平均は ${f(first)} BPM でした。`;
  const d = last - first;
  return `あなたの心拍：はじめの${BASELINE_SEC}秒の平均 ${f(first)} BPM → 最後の30秒の平均 ${f(last)} BPM（${d >= 0 ? '+' : '−'}${f(Math.abs(d))}）\n` +
         `胸の振動：${f(s.fake0 ?? first)} BPM から ${f(s.fake)} BPM へ${TARGET >= 0 ? '速く' : '遅く'}なりました`;
}

let chartGeom = null;
function drawChart() {
  const cv = $('chart'), dpr = Math.min(2, devicePixelRatio || 1);
  const W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const h = s.hist;
  if (h.length < 2) return;
  const T = Math.max(h[h.length - 1][0], 1);
  const vals = h.flatMap((r) => (r[3] ? [r[1], r[2]] : [r[2]]));
  let lo = Math.floor(Math.min(...vals) - 3), hi = Math.ceil(Math.max(...vals) + 3);
  const m = { l: 44, r: 104, t: 26, b: 30 };
  const X = (t) => m.l + (t / T) * (W - m.l - m.r), Y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  chartGeom = { X, Y, T, m, W, H };
  g.font = '12px "Segoe UI", system-ui, sans-serif';

  // 段階の帯：同じテンポ／速くなる（変わる）／保つ
  const bands = [[0, BASELINE_SEC, '同じテンポ'], [BASELINE_SEC, BASELINE_SEC + RAMP_SEC, TARGET >= 0 ? '速くなる' : '遅くなる'],
                 [BASELINE_SEC + RAMP_SEC, T, '保つ']];
  bands.forEach(([a, b, label], i) => {
    if (a >= T) return;
    const x0 = X(a), x1 = X(Math.min(b, T));
    if (i === 1) { g.fillStyle = 'rgba(255,255,255,0.04)'; g.fillRect(x0, m.t, x1 - x0, H - m.t - m.b); }
    g.fillStyle = '#8a8c93'; g.textAlign = 'center';
    if (x1 - x0 > 50) g.fillText(label, (x0 + x1) / 2, m.t + 14);
  });

  // 目盛り（横線は控えめに）
  g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 1; g.fillStyle = '#8a8c93'; g.textAlign = 'right';
  const step = hi - lo > 30 ? 10 : 5;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    g.beginPath(); g.moveTo(m.l, Y(v) + 0.5); g.lineTo(W - m.r, Y(v) + 0.5); g.stroke();
    g.fillText(String(v), m.l - 8, Y(v) + 4);
  }
  g.textAlign = 'center';
  const tstep = T > 120 ? 30 : T > 40 ? 10 : 5;
  for (let t = 0; t <= T + 0.01; t += tstep) g.fillText(`${t}秒`, X(t), H - 10);
  g.save(); g.textAlign = 'left'; g.fillText('BPM', 4, 12); g.restore();

  // 線：本来の心拍（途切れたところは線を切る）と、胸の振動
  const line = (idx, color, useGap) => {
    g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
    let pen = false;
    for (const r of h) {
      if (useGap && !r[3]) { pen = false; continue; }
      const x = X(r[0]), y = Y(r[idx]);
      pen ? g.lineTo(x, y) : g.moveTo(x, y); pen = true;
    }
    g.stroke();
  };
  line(2, '#2f9fd8', false);
  line(1, '#d18f22', true);

  // 線の端に名前を添える
  const lastReal = [...h].reverse().find((r) => r[3]), lastRow = h[h.length - 1];
  let yr = lastReal ? Y(lastReal[1]) : null, yf = Y(lastRow[2]);
  if (yr !== null && Math.abs(yr - yf) < 16) { const mid = (yr + yf) / 2, up = yr < yf ? -1 : 1; yr = mid + up * 8; yf = mid - up * 8; }
  g.textAlign = 'left'; g.fillStyle = '#e9e9ea';
  if (yr !== null) g.fillText('あなたの心拍', W - m.r + 8, yr + 4);
  g.fillText('胸の振動', W - m.r + 8, yf + 4);
}

// グラフの上にカーソルを置くと、その時刻の値を出す
$('chart').addEventListener('pointermove', (e) => {
  if (!chartGeom || s.hist.length < 2) return;
  const { X, T, m, W } = chartGeom, rect = e.target.getBoundingClientRect(), px = e.clientX - rect.left;
  const t = ((px - m.l) / (W - m.l - m.r)) * T;
  if (t < 0 || t > T) { $('tip').hidden = true; drawChart(); return; }
  const r = s.hist.reduce((b, row) => (Math.abs(row[0] - t) < Math.abs(b[0] - t) ? row : b));
  drawChart();
  const g = e.target.getContext('2d');
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(X(r[0]) + 0.5, chartGeom.m.t); g.lineTo(X(r[0]) + 0.5, chartGeom.H - chartGeom.m.b); g.stroke();
  for (const [v, col, ok] of [[r[1], '#d18f22', r[3]], [r[2], '#2f9fd8', true]]) {
    if (!ok) continue;
    g.fillStyle = col; g.strokeStyle = '#121417'; g.lineWidth = 2;
    g.beginPath(); g.arc(X(r[0]), chartGeom.Y(v), 4.5, 0, Math.PI * 2); g.fill(); g.stroke();
  }
  const tip = $('tip');
  tip.hidden = false;
  tip.textContent = `${r[0].toFixed(1)} 秒\nあなたの心拍 ${r[3] ? r[1].toFixed(0) + ' BPM' : '—'}\n胸の振動 ${r[2].toFixed(1)} BPM`;
  const x = X(r[0]);
  tip.style.left = `${x + 12 + 170 > W ? x - 12 - tip.offsetWidth : x + 12}px`;
});
$('chart').addEventListener('pointerleave', () => { $('tip').hidden = true; drawChart(); });
addEventListener('resize', () => { if (s.phase === 'done') drawChart(); });

addEventListener('keydown', (e) => {
  if (e.key === 'Escape') finish(true);
  else if (e.key === 'd' || e.key === 'D') { showInfo = !showInfo; infoEl.style.display = showInfo ? 'block' : 'none'; }
  else if (e.key === 'f' || e.key === 'F' || e.key === 'F11') {
    e.preventDefault();
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  }
});
addEventListener('resize', () => fluid.resize());

// ------------------------------------------------------------ 拍と絵具
// 1拍 = 強い拍と 0.18 秒後の弱い拍（振動の波形と同じリズム）
const pulses = [];   // { at(ms), who: 'real' | 'fake', k }
function queueBeat(who, atMs) {
  pulses.push({ at: atMs, who, k: 1.0 }, { at: atMs + 180, who, k: 0.55 });
}
let vclock = 0;
synth.onBeat = (ms) => { if (s.playing && !NOVIB) queueBeat('fake', vclock + (ms - performance.now())); };

// 本来の心拍の注ぎ口：四方の辺の中ほどを、ゆっくり揺れる。dir は流し込む向き
function realEmitters(t) {
  const w = (a, b) => 0.5 + 0.18 * Math.sin(t * a + b) + 0.05 * Math.sin(t * 0.61 + b * 3);
  return [
    { x: 0.012, y: w(0.23, 0), dx: 1, dy: 0 },
    { x: 0.988, y: w(0.19, 2.1), dx: -1, dy: 0 },
    { x: w(0.17, 4.0), y: 0.985, dx: 0, dy: -1 },
    { x: w(0.21, 5.3), y: 0.015, dx: 0, dy: 1 },
  ];
}

const acc = { real: 0, fake: 0 };
let prev = performance.now(), clock = 0, realBpm = 72;
function frame(t) {
  const dt = Math.min(1 / 30, (t - prev) / 1000);
  prev = t;
  fluid.resize();
  update(dt);
  fluid.render();
  requestAnimationFrame(frame);
}

function update(dt) {
  clock += dt;
  vclock += dt * 1000;
  const now = vclock;
  realBpm = hr.current(dt);
  const active = s.phase === 'sync' || s.phase === 'ramp' || s.phase === 'hold';

  if (active) {
    s.t += dt;
    if (s.phase === 'sync') {
      // 偽心拍は本来の心拍に合わせる（心拍計の値は 1 BPM 刻みなので、なめらかにして追う）
      s.fake += (realBpm - s.fake) * Math.min(1, dt / 3);
      s.baseSum += realBpm * dt; s.baseN += dt;
      if (s.t >= BASELINE_SEC) startRamp();
    } else {
      const k = clamp01((s.t - BASELINE_SEC) / Math.max(0.001, RAMP_SEC));
      s.depart = k * k * (3 - 2 * k);
      s.fake = lerp(s.fake0, s.baseline * (1 + TARGET), s.depart);
      if (s.phase === 'ramp' && k >= 1) s.phase = 'hold';
      // 近さ：本来の心拍が基準のままなら 0、偽心拍と同じになれば 1（偽心拍が基準からどれだけ離れたかで割る）
      s.close = clamp01(1 - Math.abs(realBpm - s.fake) / Math.max(1.0, Math.abs(s.fake - s.baseline)));
      s.closeSmooth += (s.close - s.closeSmooth) * Math.min(1, dt / 3);
    }
    if (!NOVIB) synth.setRate(s.fake / 60);
    if (s.t - s.lastHist >= 0.5) { s.lastHist = s.t; s.hist.push([s.t, realBpm, s.fake, hr.receiving()]); }
  }
  const c = s.closeSmooth;
  // 偽心拍の色：離れていくにつれて金色から青緑へ。本来の心拍の色：近いほど偽心拍の色へ
  const fakeCol = fromOklab(mixLab(REAL_LAB, FAKE_LAB, s.depart));
  const realCol = fromOklab(mixLab(REAL_LAB, toOklab(fakeCol), c));

  // 本来の心拍：はじめの 8 秒は勢いよくあふれ出し、偽心拍が始まると少し穏やかにする
  const gush = s.phase === 'sync' ? lerp(1.8, 1.0, clamp01(s.t / 8)) : active ? lerp(1.0, 0.65, s.depart) : 0;
  const ems = realEmitters(clock);
  if (active) {
    acc.real += dt * realBpm / 60;
    if (acc.real >= 1) { acc.real -= 1; queueBeat('real', now); }
    for (const e of ems) {
      fluid.push(e.x, e.y, e.dx * FLOW * gush * dt, e.dy * FLOW * gush * dt, 0.004);
      fluid.paint(e.x, e.y, realCol, 0.35, 0.0035);
    }
  }

  // 偽心拍：真ん中にぽつんと置く（偽心拍が離れ始めてから）。近いほど大きく、拍ごとに外へ広がる
  const fakeOn = s.phase === 'ramp' || s.phase === 'hold';
  const appear = clamp01(s.depart * 3);
  if (active && NOVIB) { acc.fake += dt * s.fake / 60; if (acc.fake >= 1) { acc.fake -= 1; queueBeat('fake', now); } }
  if (fakeOn) fluid.paint(0.5, 0.5, fakeCol, 0.5 * appear, lerp(0.0010, 0.010, c) * appear + 0.0002);

  for (let i = pulses.length - 1; i >= 0; i--) {
    const p = pulses[i];
    if (p.at > now) continue;
    pulses.splice(i, 1);
    if (!active) continue;
    if (p.who === 'real') {
      for (const e of ems) {
        const wob = (Math.random() - 0.5) * 0.3, f = PULSE * p.k * gush;
        fluid.push(e.x, e.y, (e.dx + e.dy * wob) * f, (e.dy + e.dx * wob) * f, 0.006 * p.k);
        fluid.paint(e.x, e.y, realCol, 0.8 * p.k, 0.008 * p.k);
      }
    } else if (fakeOn) {
      const r = lerp(0.0018, 0.016, c) * p.k * appear;
      fluid.paint(0.5, 0.5, fakeCol, 0.9 * p.k, r);
      const f = PULSE * 0.55 * lerp(0.12, 1.0, c) * p.k, n = 7, a0 = Math.random() * Math.PI;
      for (let j = 0; j < n; j++) {
        const a = a0 + (j / n) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
        fluid.push(0.5 + dx * 0.012, 0.5 + dy * 0.02, dx * f, dy * f, 0.0015 + 0.003 * c);
      }
    }
  }

  // 液体の流れの速さ：心拍が速いほど速く、遅いほど遅く流す（内部時計のペースメーカーのたとえ。
  // パルスが多いほど時間が長く感じられる）。基準はまだ決まっていなければ、それまでの平均
  if (active) {
    const ref = s.baseline ?? s.baseSum / Math.max(0.001, s.baseN);
    const bpm = SPEED_SRC === 'fake' ? s.fake : realBpm;
    const target = Math.min(2.5, Math.max(0.4, 1 + SPEED_GAIN * (bpm / (ref || bpm) - 1)));
    s.speed += (target - s.speed) * Math.min(1, dt / 2);
  }
  fluid.step(dt * s.speed);

  if (active) {
    if (log && s.t - lastLogged >= 0.5) {
      lastLogged = s.t;
      log.add([s.t.toFixed(2), s.phase, realBpm.toFixed(1), s.fake ? s.fake.toFixed(2) : '', s.baseline ? s.baseline.toFixed(1) : '',
               s.phase === 'sync' ? '' : s.close.toFixed(3), s.speed.toFixed(3), TARGET, hr.receiving() ? 1 : 0]);
    }
    if (s.t >= LIMIT) finish(false);
  }
  if (showInfo) {
    infoEl.textContent =
      `本来 ${realBpm.toFixed(1)} BPM\n偽心拍 ${s.playing ? s.fake.toFixed(1) + ' BPM' : '—'}\n基準 ${s.baseline ? s.baseline.toFixed(1) : '—'}\n` +
      `近さ ${s.baseline ? c.toFixed(2) : '—'}\n流れの速さ ×${s.speed.toFixed(2)}\n${s.phase}  ${s.t.toFixed(1)} / ${LIMIT} 秒` +
      `${SIMULATE ? '\nsimulate' : '\n' + diagText()}${NOVIB ? '  振動なし' : ''}`;
  }
}

if (P.has('debug')) window.__mix = { s, update, finish };   // 動作確認用（コンソールから時間を進める）
if (AUTOSTART) begin();
requestAnimationFrame(frame);
