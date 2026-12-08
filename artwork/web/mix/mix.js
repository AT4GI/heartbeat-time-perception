// 作品2（案）「ふたつの心拍」— 右から本来の心拍の色、左から人工の心拍（胸の振動）の色が流れ込み、液体の絵具のように混ざる。
// 心拍の速さを色にする：基準（最初に測った安静時の心拍）より遅いほど青、基準に近いほど金色、速いほど赤。
// 人工の心拍に本来の心拍が引き寄せられれば、右の色が左の色に近づき、画面全体が一つの色にまとまっていく。
//
// URL オプション（例: mix/?simulate&mode=drift&target=-0.1）
//   simulate          センサーなし（模擬心拍。デモ用に、模擬心拍がゆっくり人工の心拍へ引き寄せられる。simpull=0 で止める）
//   mode=drift        はじめ baseline 秒は人工＝本来（同じ色）→ ramp 秒かけて基準の (1+target) 倍へ → 最後まで保つ（既定）
//   mode=mouse        カーソルの高さで人工の心拍を ±10% 動かす（作品1と同じ操作。上＝速い）
//   mode=fixed&bpm=60 人工の心拍を一定の BPM にする
//   target=-0.1  baseline=30  ramp=30  seconds=180
//   colors=absolute   基準ではなく BPM そのもので色を決める（55 BPM＝青、75＝金、95＝赤）
//   novib             振動を出さない（画面だけ）     nolog   記録を保存しない
//   warmup=20         開く前に 20 秒ぶん流しておく（はじめから画面に絵具が広がった状態にする。既定 20）
//   flow=60  pulse=260  拍の間に流れ込む強さ／拍ごとに押し出す強さ
//   thick             はじめの版のどろどろの絵具にする（既定は血液のようなさらさらの液）
//   autostart         すぐにスタートする（simulate かつ novib のときだけ。動作確認用）
//
// 操作：クリック/スペース＝スタート（最初のクリックでセンサーに接続し、つながったらそのままスタート）、Esc＝ストップ、C＝絵具を消す、D＝数値の表示、F＝全画面
import { HeartRate, HeartbeatSynth, CsvLog, params } from '../common/heart.js';
import { Fluid } from './fluid.js';

const P = params();
const SIMULATE = P.has('simulate');
const MODE = P.str('mode', 'drift');
const TARGET = P.num('target', -0.10);
const BASELINE_SEC = P.num('baseline', 30);
const RAMP_SEC = P.num('ramp', 30);
const LIMIT = P.num('seconds', 180);
const FIXED_BPM = P.num('bpm', 60);
const ABSOLUTE = P.str('colors', 'relative') === 'absolute';
const NOVIB = P.has('novib');
const NOLOG = P.has('nolog');
const SIMPULL = SIMULATE && P.num('simpull', 1) !== 0;
const MAX_OFFSET = 0.10;
const WARMUP = P.num('warmup', 20);
const FLOW = P.num('flow', 60);      // 拍の間に流れ込む強さ
const PULSE = P.num('pulse', 260);   // 拍ごとに押し出す強さ
const AUTOSTART = P.has('autostart') && SIMULATE && NOVIB;

// ------------------------------------------------------------ 色（心拍の速さ → 絵具の色）
// 遅い：群青 → 青緑 → 基準：金 → 朱 → 速い：紅。隣どうしを OKLab で補間して、途中の色がにごらないようにする
const STOPS = [[0.12, 0.22, 0.80], [0.05, 0.56, 0.62], [0.94, 0.70, 0.25], [0.93, 0.36, 0.14], [0.80, 0.08, 0.30]];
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
const LAB = STOPS.map(toOklab);
function colorFor(bpm, base) {
  // t: −1（遅い）〜 0（基準）〜 +1（速い）。相対：基準の ±15% で端の色、絶対：75 BPM ± 20
  const t = ABSOLUTE ? (bpm - 75) / 20 : (bpm / base - 1) / 0.15;
  const x = (Math.max(-1, Math.min(1, t)) + 1) * 2;          // 0〜4（STOPS の位置）
  const i = Math.min(3, Math.floor(x)), k = x - i;
  return fromOklab(LAB[i].map((v, j) => v + (LAB[i + 1][j] - v) * k));
}

// ------------------------------------------------------------ 画面と状態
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

const hr = new HeartRate({ simulate: SIMULATE, onStatus: showStatus });
const synth = new HeartbeatSynth();
const s = { running: false, done: false, t: 0, baseline: null, baseSum: 0, baseN: 0, mouseOffset: 0, artBpm: 72 };
let log = null, lastLogged = -1, connecting = false, showInfo = P.has('info');
if (showInfo) infoEl.style.display = 'block';
if (SIMPULL) hr.simPull = () => s.artBpm;

function phase() {
  if (!s.running) return s.done ? 'done' : 'idle';
  if (MODE !== 'drift') return MODE;
  if (s.t < BASELINE_SEC) return 'baseline';
  if (s.t < BASELINE_SEC + RAMP_SEC) return 'ramp';
  return 'hold';
}

// 人工の心拍の BPM
function artificialBpm(real) {
  const base = s.baseline ?? real;
  switch (MODE) {
    case 'mouse': return real * (1 + s.mouseOffset);
    case 'fixed': return FIXED_BPM;
    default: {
      if (!s.running || s.t < BASELINE_SEC) return real;
      const k = Math.min(1, (s.t - BASELINE_SEC) / Math.max(0.001, RAMP_SEC));
      const eased = k * k * (3 - 2 * k);
      return base * (1 + TARGET * eased);
    }
  }
}

async function start() {
  if (s.running) return;
  if (!hr.simulate && !hr.connected && !connecting) {
    // 接続できたら、もう一度クリックしなくてもそのままスタートする（できなければ、次のクリックでもう一度接続を試す。
    // Web Bluetooth が使えないブラウザでは 72 BPM のままスタートする）
    connecting = true;
    if (!NOVIB) await synth.init();
    const ok = await hr.connect();
    connecting = false;
    if (!ok && navigator.bluetooth) return;
  }
  if (connecting) return;
  if (!NOVIB) await synth.init();
  Object.assign(s, { running: true, done: false, t: 0, baseline: null, baseSum: 0, baseN: 0 });
  if (!NOLOG) {
    log = new CsvLog(`mix${SIMULATE ? '_simulate' : ''}`,
      ['t_sec', 'phase', 'real_bpm', 'artificial_bpm', 'baseline_bpm', 'mode', 'target', 'sensor_connected']);
    lastLogged = -1;
  }
  if (!NOVIB) synth.start(artificialBpm(hr.current()) / 60);
}

function stop(done = false) {
  if (!s.running) return;
  s.running = false;
  s.done = done;
  synth.stop();
  if (log) { log.download(); log = null; }
}

addEventListener('pointerdown', (e) => { if (e.button === 0) start(); });
addEventListener('pointermove', (e) => {
  const h = innerHeight;
  const frac = Math.min(1, Math.max(0, (e.clientY - h * 0.1) / (h * 0.8)));
  s.mouseOffset = MAX_OFFSET * (1 - 2 * frac);
});
addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); start(); }
  else if (e.key === 'Escape') stop();
  else if (e.key === 'c' || e.key === 'C') fluid.dye = fluid.double(fluid.dye.w, fluid.dye.h);
  else if (e.key === 'd' || e.key === 'D') { showInfo = !showInfo; infoEl.style.display = showInfo ? 'block' : 'none'; }
  else if (e.key === 'f' || e.key === 'F' || e.key === 'F11') {
    e.preventDefault();
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  }
});
addEventListener('resize', () => fluid.resize());

// ------------------------------------------------------------ 拍と絵具の注ぎ込み
// 1拍 = 強い拍と 0.18 秒後の弱い拍（振動の波形と同じリズム）。拍ごとに絵具を押し出す
const pulses = [];   // { at(ms), side: -1 左 / +1 右, k }
function queueBeat(side, atMs) {
  pulses.push({ at: atMs, side, k: 1.0 }, { at: atMs + 180, side, k: 0.55 });
}
let vclock = 0;     // 画面の時計（ms）。warmup で先に進めるので performance.now とは別に持つ
synth.onBeat = (ms) => { if (s.running && !NOVIB) queueBeat(-1, vclock + (ms - performance.now())); };

const phaseAcc = { left: 0, right: 0 };
function emitter(side, t) {
  // 注ぎ口は画面の端の中ほどを、ゆっくり上下に揺れる（左右で揺れ方を変える）
  const y = 0.5 + 0.16 * Math.sin(t * (side < 0 ? 0.23 : 0.19) + (side < 0 ? 0 : 2.1)) + 0.05 * Math.sin(t * 0.61 + side);
  return [side < 0 ? 0.015 : 0.985, y];
}

let prev = performance.now(), clock = 0;
let realBpm = 72, artBpm = 72;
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
  if (s.running) {
    s.t += dt;
    if (s.t < BASELINE_SEC || MODE !== 'drift') { s.baseSum += realBpm * dt; s.baseN += dt; }
    if (MODE === 'drift' && s.t >= BASELINE_SEC && s.baseline === null) s.baseline = s.baseSum / Math.max(0.001, s.baseN);
  }
  const base = s.baseline ?? (s.baseN > 0 ? s.baseSum / s.baseN : realBpm);
  artBpm = s.artBpm = artificialBpm(realBpm);
  if (s.running && !NOVIB) synth.setRate(artBpm / 60);

  const realCol = colorFor(realBpm, base), artCol = colorFor(artBpm, base);
  const emitting = !s.done;

  // 右（本来の心拍）の拍は BPM から作る。左（人工）は振動の拍に合わせる（振動がないときは BPM から作る）
  phaseAcc.right += dt * realBpm / 60;
  if (phaseAcc.right >= 1) { phaseAcc.right -= 1; if (emitting) queueBeat(+1, now); }
  if (!s.running || NOVIB) {
    phaseAcc.left += dt * artBpm / 60;
    if (phaseAcc.left >= 1) { phaseAcc.left -= 1; if (emitting) queueBeat(-1, now); }
  }

  const [lx, ly] = emitter(-1, clock), [rx, ry] = emitter(+1, clock);
  if (emitting) {
    // 拍の間も少しずつ流れ込む
    fluid.push(lx, ly, FLOW * dt, 0, 0.004);
    fluid.push(rx, ry, -FLOW * dt, 0, 0.004);
    fluid.paint(lx, ly, artCol, 0.35, 0.0035);
    fluid.paint(rx, ry, realCol, 0.35, 0.0035);
  }
  for (let i = pulses.length - 1; i >= 0; i--) {
    const p = pulses[i];
    if (p.at > now) continue;
    pulses.splice(i, 1);
    const [x, y] = p.side < 0 ? [lx, ly] : [rx, ry];
    const wobble = (Math.random() - 0.5) * 0.25;
    fluid.push(x, y, -p.side * PULSE * p.k, PULSE * p.k * wobble, 0.006 * p.k);
    fluid.paint(x, y, p.side < 0 ? artCol : realCol, 0.8 * p.k, 0.009 * p.k);
  }

  fluid.step(dt);

  if (s.running) {
    if (log && s.t - lastLogged >= 0.5) {
      lastLogged = s.t;
      log.add([s.t.toFixed(2), phase(), realBpm.toFixed(1), artBpm.toFixed(2), base.toFixed(1), MODE, TARGET, hr.connected || SIMULATE ? 1 : 0]);
    }
    if (s.t >= LIMIT) stop(true);
  }
  if (showInfo) {
    infoEl.textContent =
      `本来 ${realBpm.toFixed(1)} BPM（右）\n人工 ${artBpm.toFixed(1)} BPM（左）\n基準 ${base.toFixed(1)} BPM\n` +
      `${phase()}  ${s.t.toFixed(1)} / ${LIMIT} 秒\nmode=${MODE}${SIMULATE ? '  simulate' : ''}${NOVIB ? '  振動なし' : ''}`;
  }
}

// はじめに warmup 秒ぶん流しておく（スタート前の状態。両方とも本来の心拍の色）
if (AUTOSTART) start();
const warmSteps = Math.round(WARMUP * 30);
for (let i = 0; i < warmSteps; i++) {
  update(1 / 30);
  if (P.has('debug') && i % 150 === 0) console.log('[debug]', i, JSON.stringify(fluid.stats('dye')), JSON.stringify(fluid.stats('vel')));
}
requestAnimationFrame(frame);
