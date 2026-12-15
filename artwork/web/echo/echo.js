// 作品3「時間の残響」（仮題）
// 心拍のテンポで鳴るアンビエント音楽の中で、実験と同じ時間再生課題を何回か行う。
//   ・図形が見えていた長さを覚え、消えたら同じ長さだと思うだけスペースを押し続ける
//   ・覚える図形は、1回目は実験と同じ白丸。白丸を神経細胞の本体に見立て、1回終えるごとに枝が1本伸びる（それまでの枝は残る）
//   ・枝は、その回の心拍でできている：枝の上の点＝見えていた間の心拍の数、枝の長さ＝押していた間の心拍の数
//     長く再現した回は点の列を越えて伸び、先が分かれる。短く再現した回は点の列まで届かない
//   ・拍ごとに、白丸から光の点が枝に沿って流れる（心拍＝脳へのパルス、という見立て）
//   ・?rings で前の「線の年輪」に戻せる
//   ・ずれ（再現した長さ÷本来の長さ）は音楽のリバーブの深さにもなり、1回ごとにフレーズが1つ重なる
//   ・課題の合間は、それまでの図形がうっすら残る
//   ・終わると、図形の移り変わり・ずれ・心拍のグラフを見せ、できた曲を保存できる
// 課題は、心拍のテンポの小節の区切り（4小節ごと）で始まる。
//
// URL オプション
//   simulate          センサーなし（模擬心拍）
//   trials=6          課題の回数（4・6・8秒を順番を混ぜて2回ずつ）
//   targets=4,6,8     覚える長さ（秒）
//   rings             図形を前の「線の年輪」にする
//   intro=4           はじめに音楽だけ流す小節数
//   vib               準備の画面で「胸の振動」をはじめから選んでおく
//   nolog  info       記録なし／数値を表示した状態で開く
//   autostart         準備の画面を飛ばす（simulate のときだけ。動作確認用）
//   autorespond       スペースを自動で押す（動作確認用）
//   debug             動作確認用（window.__echo）
// キー：スペース＝再現（押し続ける）、Esc＝やめる、D＝数値の表示、F＝全画面
import { HeartRate, HeartbeatSynth, CsvLog, params } from '../common/heart.js';
import { Ambient } from './music.js';

const P = params();
const SIMULATE = P.has('simulate');
const NOLOG = P.has('nolog');
const TARGETS = P.str('targets', '4,6,8').split(',').map(Number).filter((x) => x > 0);
const N_TRIALS = P.num('trials', 6);
const INTRO_BARS = P.num('intro', 4);
const AUTOSTART = P.has('autostart') && SIMULATE;
const AUTORESPOND = P.has('autorespond');

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, k) => a + (b - a) * k;

// ------------------------------------------------------------ 部品
let statusTimer;
function showStatus(text) {
  $('status').textContent = text;
  $('status').classList.add('show');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => $('status').classList.remove('show'), 5000);
}

const s = { phase: 'setup', playing: false };
const hr = new HeartRate({ simulate: SIMULATE, onStatus: (t) => { if (s.playing) showStatus(t); } });
const music = new Ambient();
const synth = new HeartbeatSynth();
let showInfo = P.has('info');
if (showInfo) $('info').style.display = 'block';

// ------------------------------------------------------------ 図形
// 図形は { branches: [枝, …], bands: [層, …] }。中心にはいつも、実験と同じ白丸（半径 1）がある。
// ふだんは「神経細胞」：白丸を細胞の本体として、1回ごとに枝が1本伸びる（?rings で前の「線の年輪」）
//   ・枝の上の点＝形が見えていた間の心拍の数（1拍＝1点）
//   ・枝の長さ＝スペースを押していた間の心拍の数（1拍＝1歩）
//   ・押していた間の心拍の方が多い（長く再現した）→ 枝は点の列を越えて伸び、先が分かれる
//     少ない（短く再現した）→ 枝は点の列まで届かずに止まる（届かなかった点は、白抜きで残る）
const RINGS = P.has('rings');
const STEP = 0.36;        // 1拍で伸びる長さ（白丸の半径＝1）
const FIRST = () => ({ bands: [], branches: [] });
const copyEls = (c) => ({ bands: c.bands.slice(), branches: c.branches.slice() });

function rng(seed) {   // 決まった並びの乱数（同じ回は同じ線になるように）
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---- 神経細胞の枝
// 中心線（ゆるく曲がる）を細かい点の列で持つ。start＝出発点、heading＝向き、len＝長さ
function wander(R, start, heading, len, bend) {
  const pts = [start], ds = 0.04, p1 = R() * 6.28, p2 = R() * 6.28;
  let [x, y] = start, h = heading;
  for (let d = ds; d <= len + 1e-6; d += ds) {
    h = heading + bend * (0.6 * Math.sin(d * 1.3 + p1) + 0.4 * Math.sin(d * 3.1 + p2));
    x += Math.cos(h) * ds; y += Math.sin(h) * ds;
    pts.push([x, y]);
  }
  return pts;
}
const at = (pts, d) => pts[clamp(Math.round(d / 0.04), 0, pts.length - 1)];
function makeBranch(angle, showBeats, holdBeats, seed) {
  const R = rng(seed);
  const L = Math.max(0.15, holdBeats * STEP), Ld = showBeats * STEP;
  const spine = wander(R, [Math.cos(angle), Math.sin(angle)], angle, Math.max(L, Ld) + STEP, 0.22);
  const dots = [];
  for (let k = 1; k <= Math.floor(showBeats + 1e-6); k++) dots.push(k * STEP);
  const twigs = [];
  // 枝の途中の小さなとげ（見た目のため。数は決まった乱数）
  const nSpine = 1 + Math.floor(R() * 3);
  for (let i = 0; i < nSpine; i++) {
    const d = L * (0.25 + 0.6 * R());
    const [px, py] = at(spine, d), [qx, qy] = at(spine, d + 0.04);
    const h = Math.atan2(qy - py, qx - px) + (R() < 0.5 ? -1 : 1) * (0.5 + 0.5 * R());
    twigs.push({ from: d, pts: wander(R, [px, py], h, 0.12 + 0.18 * R(), 0.3), w: 0.35, late: false });
  }
  // 長く再現した分だけ、先が分かれる（1拍多いごとに1本、最大6本）
  const extra = holdBeats - showBeats;
  if (extra > 0.5) {
    const n = Math.min(6, Math.round(extra) + 1), [tx, ty] = at(spine, L), [ux, uy] = at(spine, L - 0.04);
    const h0 = Math.atan2(ty - uy, tx - ux);
    for (let i = 0; i < n; i++) {
      const h = h0 + (n === 1 ? 0 : (i / (n - 1) - 0.5) * Math.min(2.2, 0.55 * n)) + (R() - 0.5) * 0.2;
      const tw = wander(R, [tx, ty], h, 0.25 + 0.35 * R() + 0.06 * extra, 0.35);
      twigs.push({ from: L, pts: tw, w: 0.55, late: true });
      if (R() < 0.6) {   // 先のさらに先も少し分かれる
        const [ex, ey] = tw[Math.floor(tw.length * 0.6)];
        twigs.push({ from: L, pts: wander(R, [ex, ey], h + (R() < 0.5 ? -0.6 : 0.6), 0.12 + 0.15 * R(), 0.3), w: 0.3, late: true });
      }
    }
  }
  let reach = Math.max(L, Ld);
  for (const tw of twigs) for (const [x, y] of tw.pts) reach = Math.max(reach, Math.hypot(x, y) - 1);
  return { angle, spine, L, dots, twigs, showBeats, holdBeats, reach: reach + 1, born: performance.now() };
}
// 枝を描く。p＝伸び具合（0〜1、枝の先の分かれは p が 1 になってから）
function strokeBranch(g, br, U, alpha, el) {
  const grow = clamp(el / 2.6, 0, 1), late = clamp((el - 2.6) / 0.9, 0, 1);
  const upto = br.L * grow, n = Math.max(1, Math.round(upto / 0.04));
  // 根もとは太く、先は細く（短い線を少しずつ細くしながらつなぐ）
  g.globalAlpha = alpha * 0.85;
  const SEG = 6;
  for (let i = 0; i < n; i += SEG) {
    const j = Math.min(n, i + SEG), f = i / Math.max(1, br.L / 0.04);
    g.lineWidth = Math.max(1.1 / U, lerp(0.075, 0.018, f));
    g.beginPath(); g.moveTo(...br.spine[i]);
    for (let k = i + 1; k <= j; k++) g.lineTo(...br.spine[k]);
    g.stroke();
  }
  for (const tw of br.twigs) {
    const q = tw.late ? late : clamp((upto - tw.from) / 0.3, 0, 1);
    if (q <= 0) continue;
    const m = Math.max(1, Math.round((tw.pts.length - 1) * q));
    g.lineWidth = Math.max(1 / U, 0.022 * tw.w);
    g.beginPath(); g.moveTo(...tw.pts[0]);
    for (let k = 1; k <= m; k++) g.lineTo(...tw.pts[k]);
    g.stroke();
  }
  // 点＝見えていた間の心拍。枝が届いた点は塗り、届かなかった点は白抜き
  for (const d of br.dots) {
    const [x, y] = at(br.spine, d);
    const reached = d <= br.L + 1e-6;
    if (reached && d > upto) continue;
    if (!reached && grow < 1) continue;
    g.globalAlpha = alpha * (reached ? 1 : 0.75);
    g.beginPath(); g.arc(x, y, 0.055, 0, Math.PI * 2);
    if (reached) g.fill(); else { g.lineWidth = 1.2 / U; g.stroke(); }
  }
  g.globalAlpha = alpha;
}

// ---- 線の年輪（?rings）
// 1回の結果から層を作る：線の本数＝本来の長さ、層の幅＝再現した長さ、揺らぎ＝ずれ
function makeBand(inner, target, reproduced, seed) {
  const ratio = reproduced / target, lean = clamp((ratio - 1) / 0.2, -1, 1);   // +1＝長く感じた、−1＝短く感じた
  const R = rng(seed), p1 = R() * 6.28, p2 = R() * 6.28, p3 = R() * 6.28;
  const n = clamp(Math.round(target * 1.5), 5, 24);
  const width = 0.055 * reproduced, gap = 0.07;
  const big = lean > 0 ? 0.075 * lean : 0, small = lean < 0 ? 0.03 * -lean : 0;
  const fBig = 3 + Math.round(2 * Math.max(0, lean)), fSmall = 11 + Math.round(13 * Math.max(0, -lean));
  const lines = [];
  for (let j = 0; j < n; j++) {
    const r0 = inner + gap + (width * (j + 0.5)) / n, path = new Path2D(), STEPS = 360;
    for (let k = 0; k <= STEPS; k++) {
      const th = (k / STEPS) * Math.PI * 2;
      const r = r0 + big * (0.7 * Math.sin(fBig * th + p1 + j * 0.12) + 0.3 * Math.sin((2 * fBig + 1) * th + p2 - j * 0.08))
                   + small * Math.sin(fSmall * th + p3 + j * 0.9) + 0.003 * Math.sin(29 * th + p2 + j);
      const x = r * Math.cos(th), y = r * Math.sin(th);
      k ? path.lineTo(x, y) : path.moveTo(x, y);
    }
    lines.push({ path, len: 2 * Math.PI * r0 * 1.15 });
  }
  return { lines, inner, outer: inner + gap + width + big + small, ratio, born: performance.now() };
}

// 1回の結果を図形に足す
function applyResult(c, rec, i, angle) {
  if (RINGS) {
    const inner = c.bands.length ? c.bands.at(-1).outer : 1;
    c.bands = c.bands.concat([makeBand(inner, rec.target, rec.reproduced, 1000 + i * 7919 + Math.round(rec.reproduced * 1000))]);
  } else {
    c.branches = c.branches.concat([makeBranch(angle, rec.showBeats, rec.holdBeats, 1000 + i * 7919 + Math.round(rec.reproduced * 1000))]);
  }
}
// 画面に収まる大きさ（最初の白丸の半径を何ピクセルにするか）
function unitFor(c, W, H) {
  let outer = c.bands.length ? c.bands.at(-1).outer : 1;
  for (const br of c.branches) outer = Math.max(outer, br.reach);
  return Math.min(Math.min(W, H) * 0.13, (Math.min(W, H) * 0.46) / outer);
}
// 心拍のしるし：拍ごとに、白丸から光の点が枝に沿って外へ流れる
function drawPulses(g, c, pulses, now, alpha) {
  for (const pu of pulses) {
    const k = (now - pu.t) / 1100;
    if (k < 0 || k > 1) continue;
    const br = c.branches.length ? c.branches[pu.which % c.branches.length] : null;
    const d = k * (br ? br.L : 1.6);
    const [x, y] = br ? at(br.spine, d) : [Math.cos(pu.angle) * (1 + d), Math.sin(pu.angle) * (1 + d)];
    g.globalAlpha = alpha * (1 - k) * 0.9;
    g.beginPath(); g.arc(x, y, 0.07, 0, Math.PI * 2); g.fill();
  }
}
// 図形を描く。grow＝新しい部分を描き足していくとき（時刻を渡す）
function drawEls(g, cx, cy, U, c, alpha = 1, grow = null, pulses = null) {
  g.save();
  g.translate(cx, cy); g.scale(U, U);
  g.globalAlpha = alpha;
  g.fillStyle = '#f2f2f2';
  g.beginPath(); g.arc(0, 0, 1, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#f2f2f2'; g.lineWidth = 1 / U; g.lineCap = 'round'; g.lineJoin = 'round';
  for (const band of c.bands) {
    const el = grow === null ? Infinity : (grow - band.born) / 1000;
    band.lines.forEach((ln, j) => {
      const p = clamp((el - j * 0.05) / 1.8, 0, 1);
      if (p <= 0) return;
      if (p < 1) g.setLineDash([ln.len * p, ln.len * 2]); else g.setLineDash([]);
      g.globalAlpha = alpha * 0.7;
      g.stroke(ln.path);
    });
  }
  g.setLineDash([]);
  for (const br of c.branches) strokeBranch(g, br, U, alpha, grow === null ? Infinity : (grow - br.born) / 1000);
  if (pulses && grow !== null) drawPulses(g, c, pulses, grow, alpha);
  g.restore();
}

// ------------------------------------------------------------ 準備の画面
let soundOk = false, connecting = false, useVib = P.has('vib');
const sinkOk = 'setSinkId' in AudioContext.prototype;
const musicSink = () => (useVib && sinkOk ? $('outMusic').value : undefined);
const vibSink = () => (useVib && sinkOk ? $('outVib').value : undefined);

$('soundTest').onclick = async () => {
  await music.init(musicSink());
  music.preview();
  $('soundState').textContent = '鳴っています…';
  $('soundYes').hidden = false;
};
$('soundYes').onclick = () => {
  soundOk = true;
  $('soundYes').hidden = true;
  $('soundState').textContent = '✓ 音を確かめました';
  $('soundState').className = 'state good';
  $('stepSound').classList.add('ok');
};

$('useVib').checked = useVib;
$('vibBox').hidden = !useVib;
$('useVib').onchange = () => { useVib = $('useVib').checked; $('vibBox').hidden = !useVib; };
if (!sinkOk) $('outState').textContent = 'このブラウザでは出力先を分けられません（音楽も振動も既定の出力から出ます）';
$('pickOut').onclick = async () => {
  if (!sinkOk) return;
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true });
    st.getTracks().forEach((t) => t.stop());
  } catch (e) { $('outState').textContent = `許可されませんでした（${e.message}）`; return; }
  const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  for (const sel of [$('outMusic'), $('outVib')]) {
    sel.innerHTML = '';
    for (const d of outs) sel.add(new Option(d.label || d.deviceId, d.deviceId === 'default' ? '' : d.deviceId));
  }
  const woo = outs.find((d) => /woojer/i.test(d.label) && d.deviceId !== 'default' && d.deviceId !== 'communications');
  if (woo) $('outVib').value = woo.deviceId;
  const other = outs.find((d) => !/woojer/i.test(d.label) && d.deviceId !== 'default' && d.deviceId !== 'communications');
  $('outMusic').value = other ? other.deviceId : '';
  $('outs').hidden = false;
  $('outState').textContent = woo ? '振動の出力に Woojer を選びました' : 'Woojer が見つかりません。Bluetooth の接続を確かめてください';
  $('outState').className = woo ? 'state good' : 'state warn';
  music.setSink(musicSink());
};
$('outMusic').onchange = () => music.setSink(musicSink());
$('vibTest').onclick = async () => {
  await synth.init(vibSink());
  synth.start(72 / 60);
  $('vibState').textContent = '振動しています…';
  setTimeout(() => { synth.stop(); $('vibState').textContent = '胸に振動を感じなければ、出力先と Woojer の強さを確かめてください'; }, 3000);
};

$('hrConnect').onclick = async () => {
  if (connecting) return;
  connecting = true;
  updateSetup();
  const ok = await hr.connect();
  connecting = false;
  $('hrHint').hidden = ok;
  if (!ok) $('hrHint').textContent = hr.statusText;
  updateSetup();
};

function hrView() {
  const now = performance.now();
  if (SIMULATE) return { cls: 'good', text: '✓ 模擬心拍で試しています', ok: true, heart: true };
  if (connecting) return { cls: '', text: '一覧から HW706 を選んでください…（選ぶとつなぎます）', ok: false };
  if (hr.reconnecting) return { cls: 'warn', text: '接続が切れたので、つなぎ直しています…', ok: false };
  if (!hr.connected) {
    return hr.everConnected ? { cls: 'warn', text: '接続が切れました。もう一度「接続する」を押してください', ok: false }
                            : { cls: '', text: 'まだつながっていません', ok: false };
  }
  if (hr.receiving()) return { cls: 'good', text: '✓ つながっています', ok: true, heart: true };
  if (now - hr.lastRaw < 4000) return { cls: 'warn', text: 'つながっていますが、心拍を測れていません。腕に肌がぴったり触れるように着け直してください', ok: false };
  if (now - hr.connectedAt < 10000) return { cls: '', text: 'つながりました。心拍が届くのを待っています…', ok: false };
  return { cls: 'warn', text: '心拍が届きません。HW706 の画面に心拍が出ているか確かめてください', ok: false };
}
function updateSetup() {
  if (s.phase !== 'setup') return;
  const v = hrView(), el = $('hrState');
  el.className = `state ${v.cls}`;
  el.innerHTML = v.heart
    ? `${v.text}　<span class="heart beat" style="--period:${(60 / hr.current()).toFixed(2)}s">♥</span>${Math.round(hr.current())} BPM`
    : v.text;
  $('stepHr').classList.toggle('ok', v.ok);
  $('hrConnect').textContent = hr.connected ? 'つなぎ直す' : '接続する';
  $('hrConnect').disabled = connecting || SIMULATE;
  $('startBtn').disabled = !v.ok;
  $('goNote').textContent = !v.ok ? '心拍計がつながると押せます' : !soundOk ? '音の確認がまだです（確かめずに始めることもできます）' : '';
}
setInterval(updateSetup, 300);
updateSetup();

$('startBtn').onclick = () => begin();
$('againBtn').onclick = () => begin();
$('backBtn').onclick = () => { s.phase = 'setup'; $('end').classList.add('hidden'); $('setup').classList.remove('hidden'); updateSetup(); };

// ------------------------------------------------------------ 進行
function shuffled(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function makeTargets() {
  const out = [];
  while (out.length < N_TRIALS) out.push(...shuffled(TARGETS));   // 4・6・8 を順番を混ぜてくり返す
  return out.slice(0, N_TRIALS);
}

// 枝の向き：ほぼ等しい間隔で、順番は混ぜる
function branchAngles(n) {
  const off = Math.random() * Math.PI * 2, k = Math.max(n, 3);
  return shuffled(Array.from({ length: n }, (_, i) => off + (i / k) * Math.PI * 2 + (Math.random() - 0.5) * 0.35));
}

let log = null;
async function begin() {
  await music.init(musicSink());
  if (useVib) await synth.init(vibSink());
  Object.assign(s, {
    phase: 'intro', playing: true, t0: performance.now(), t: 0, bar: 0,
    targets: makeTargets(), trial: -1, trials: [], els: FIRST(), shown: null,
    nextTrialBar: INTRO_BARS, endBar: null, tempo: hr.current(), depth: 0.5,
    hist: [], lastHist: -1, song: null, pulses: [], afterT: null,
    angles: branchAngles(N_TRIALS),
  });
  music.setBpm(s.tempo);
  music.setDepth(0.5, 0.01);
  music.start();
  music.startRecording();
  $('setup').classList.add('hidden');
  $('end').classList.add('hidden');
  document.body.classList.add('playing');
  log = NOLOG ? null : new CsvLog(`echo${SIMULATE ? '_simulate' : ''}`,
    ['kind', 't_sec', 'bpm', 'tempo', 'sensor_receiving', 'trial', 'target_sec', 'shown_sec', 'reproduced_sec', 'ratio', 'reverb_depth',
     'beats_shown', 'beats_held']);
}

// 拍ごとに呼ばれる（音楽の拍と同じ時刻）
music.onBeat = (b, ms) => {
  if (!s.playing) return;
  if (useVib) synth.beat(synth.ctx.currentTime + 0.01);
  // 拍ごとに、白丸から光の点を1つ流す（形が見えている間と、課題の合間だけ）
  if (['show', 'intro', 'echo', 'outro'].includes(s.phase)) {
    s.pulses.push({ t: performance.now(), which: b, angle: b * 2.39996 });
    if (s.pulses.length > 12) s.pulses.shift();
  }
  if (b % 4 !== 0) return;
  const bar = s.bar = b / 4;
  if ((s.phase === 'intro' || s.phase === 'echo') && bar >= s.nextTrialBar - 1) {
    s.trial++;
    s.phase = 'fix';                 // 1小節かけて図形を消し、次の小節の頭で図形を出す
    music.bells = false;
  } else if (s.phase === 'fix' && bar >= s.nextTrialBar) {
    s.phase = 'show';
    s.showStart = performance.now();
    s.showFirstFrame = null;
    s.bpmDuring = [];
    s.bpmHold = [];
    s.shown = copyEls(s.els);         // この回に覚える図形
  } else if (s.phase === 'outro' && bar >= s.endBar) {
    finish(false);
  }
};

function startAsk() {
  s.phase = 'ask';
  s.askStart = performance.now();
  $('prompt').textContent = '同じ長さだけ、スペースを押し続ける';
  $('prompt').classList.add('show');
  if (AUTORESPOND) s.autoHold = s.targets[s.trial] * (0.8 + Math.random() * 0.45) * 1000;
}
function holdStart(ts) {
  if (s.phase !== 'ask') return;
  s.phase = 'hold';
  s.holdStart = ts;
  $('prompt').classList.remove('show');
}
function holdEnd(ts) {
  if (s.phase !== 'hold') return;
  const target = s.targets[s.trial], reproduced = (ts - s.holdStart) / 1000, ratio = reproduced / target;
  const depth = clamp(0.5 + (ratio - 1) * 2.5, 0, 1);
  const shown = s.showFirstFrame ? (s.showLastFrame - s.showFirstFrame) / 1000 : NaN;
  const avg = (a) => (a.length ? a.reduce((p, x) => p + x, 0) / a.length : hr.current());
  const bpm = avg(s.bpmDuring), bpmHold = avg(s.bpmHold);
  // 心拍の数：見えていた間（本来の長さ×心拍）と、押していた間（再現した長さ×心拍）
  const showBeats = (target * bpm) / 60, holdBeats = (reproduced * bpmHold) / 60;
  const rec = { i: s.trial + 1, target, shown, reproduced, ratio, depth, bpm, bpmHold, showBeats, holdBeats, els: s.shown,
                tShow: (s.showStart - s.t0) / 1000, tHold0: (s.holdStart - s.t0) / 1000, tHold1: (ts - s.t0) / 1000 };
  s.trials.push(rec);
  if (log) log.add(['trial', rec.tHold1.toFixed(2), bpm.toFixed(1), s.tempo.toFixed(1), '', rec.i, target, shown.toFixed(3),
                    reproduced.toFixed(3), ratio.toFixed(4), depth.toFixed(3),
                    showBeats.toFixed(2), holdBeats.toFixed(2)]);
  // 響きと音楽を変え、その回の丸をずれに合わせて変える
  s.depth = depth;
  music.setDepth(depth, 4);
  music.addLayer(ratio, depth);
  music.bells = true;
  s.afterT = performance.now();
  applyResult(s.els, rec, s.trial, s.angles[s.trial % s.angles.length]);
  rec.after = copyEls(s.els);
  // 次の課題は、2小節あけた後の、4小節の区切りから
  const nowBar = Math.floor(music.beat / 4);
  if (s.trials.length >= s.targets.length) {
    s.phase = 'outro';
    s.endBar = nowBar + 6;
  } else {
    s.phase = 'echo';
    s.nextTrialBar = Math.ceil((nowBar + 3) / 4) * 4;
  }
}
addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) holdStart(e.timeStamp); }
  else if (e.key === 'Escape') finish(true);
  else if (e.key === 'd' || e.key === 'D') { showInfo = !showInfo; $('info').style.display = showInfo ? 'block' : 'none'; }
  else if (e.key === 'f' || e.key === 'F') {
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  }
});
addEventListener('keyup', (e) => { if (e.code === 'Space') { e.preventDefault(); holdEnd(e.timeStamp); } });

async function finish(early) {
  if (!s.playing) return;
  s.playing = false;
  s.phase = 'done';
  $('prompt').classList.remove('show');
  document.body.classList.remove('playing');
  music.fadeOut(early ? 1.5 : 7);
  if (log) { log.download(); log = null; }
  setTimeout(async () => {
    s.song = await music.stopRecording();
    showEnd(early);
  }, early ? 1600 : 7200);
}

// ------------------------------------------------------------ 映像
// 課題の合間は、それまでの図形がうっすら残り、心拍に合わせて息づく。課題の間は、図形を出すときだけはっきり見せる
let prev = performance.now();
function frame(now) {
  const dt = Math.min(1 / 30, (now - prev) / 1000);
  prev = now;
  update(dt, now);
  draw(now, dt);
  requestAnimationFrame(frame);
}

function update(dt, now) {
  const bpm = hr.current(dt);
  if (s.playing) {
    s.t = (now - s.t0) / 1000;
    s.tempo += (bpm - s.tempo) * Math.min(1, dt / 3);   // 心拍の値は 1 BPM 刻みなので、なめらかにして追う
    music.setBpm(s.tempo);
    if (s.phase === 'show') s.bpmDuring.push(bpm);
    if (s.phase === 'hold') s.bpmHold.push(bpm);
    if (s.t - s.lastHist >= 0.5) {
      s.lastHist = s.t;
      s.hist.push([s.t, bpm, hr.receiving()]);
      if (log) log.add(['heart', s.t.toFixed(2), bpm.toFixed(1), s.tempo.toFixed(1), hr.receiving() ? 1 : 0, '', '', '', '', '', '', '', '']);
    }
    if (s.phase === 'gap' && now >= s.gapEnd) startAsk();
    if (AUTORESPOND && s.phase === 'ask' && now - s.askStart > 700) holdStart(now);
    if (AUTORESPOND && s.phase === 'hold' && now - s.holdStart >= s.autoHold) holdEnd(now);
  }
  // 課題の合間は、左下にいまの心拍を出す（課題の間は消す）
  const showBpm = s.playing && ['intro', 'echo', 'outro'].includes(s.phase);
  $('bpm').classList.toggle('show', showBpm);
  if (showBpm) {
    $('bpmNum').textContent = Math.round(bpm);
    $('bpmHeart').style.setProperty('--period', `${(60 / Math.max(30, s.tempo)).toFixed(2)}s`);
  }
  if (showInfo) {
    $('info').textContent = `心拍 ${bpm.toFixed(1)} BPM` + '\n' + `音楽のテンポ ${(s.tempo ?? bpm).toFixed(1)}` + '\n' +
      `${s.phase}  ${s.playing ? `${s.trial + 1}/${s.targets.length} 回目  ${s.bar}小節` : ''}` + '\n' +
      `響きの深さ ${(s.depth ?? 0.5).toFixed(2)}` +
      (s.trials?.length ? '\n' + `前回 ${s.trials.at(-1).target}秒 → ${s.trials.at(-1).reproduced.toFixed(2)}秒` : '') +
      (SIMULATE ? '\n' + 'simulate' : '');
  }
}

const stage = $('stage'), sg = stage.getContext('2d');
let faint = 0, U = null;
function draw(now, dt) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  if (stage.width !== W * dpr || stage.height !== H * dpr) { stage.width = W * dpr; stage.height = H * dpr; }
  sg.setTransform(dpr, 0, 0, dpr, 0, 0);
  sg.clearRect(0, 0, W, H);
  if (!s.playing) return;
  // 層が増えて大きくなったら、ゆっくり縮めて画面に収める
  const goal = unitFor(s.els, W, H);
  U = U === null ? goal : U + (goal - U) * Math.min(1, dt * 1.5);
  if (s.phase === 'show') {
    if (now - s.showStart >= s.targets[s.trial] * 1000) {
      s.phase = 'gap';
      s.gapEnd = now + 500;
      return;
    }
    if (s.showFirstFrame === null) s.showFirstFrame = now;
    s.showLastFrame = now;
    drawEls(sg, W / 2, H / 2, U, s.shown, 1, now, RINGS ? null : s.pulses);
    return;
  }
  // うっすら残す（「fix」の1小節で消えていき、課題の間は消える）
  const want = ['intro', 'echo', 'outro'].includes(s.phase) ? 0.32 : 0;
  faint += (want - faint) * Math.min(1, dt * (want > faint ? 0.8 : 2.5));
  if (faint < 0.005) return;
  // 再現が終わった直後は、新しい層を線で描き足しながら、少し明るく見せる
  const glowUp = s.afterT ? Math.max(0, 1 - (now - s.afterT) / 4000) : 0;
  drawEls(sg, W / 2, H / 2, U, s.els, Math.min(1, faint + 0.6 * glowUp), now, RINGS ? null : s.pulses);
}

// ------------------------------------------------------------ おわりの画面
function showEnd(early) {
  const T = s.trials;
  const f2 = (x) => x.toFixed(2);
  if (T.length) {
    // ずれが ±2.5% 未満なら「ほぼ同じ」とする
    const longer = T.filter((r) => r.ratio >= 1.025).length, shorter = T.filter((r) => r.ratio <= 0.975).length;
    const mean = T.reduce((a, r) => a + r.ratio, 0) / T.length;
    const beatsShown = T.reduce((a, r) => a + r.showBeats, 0), beatsHeld = T.reduce((a, r) => a + r.holdBeats, 0);
    $('endLead').textContent = `${T.length}回のうち、長く再現した回 ${longer}・短く再現した回 ${shorter}・ほぼ同じ回 ${T.length - longer - shorter}。` +
      `平均すると、本来の長さの ${Math.round(mean * 100)}% でした。` +
      `形が見えていた間に心臓は ${Math.round(beatsShown)} 回、スペースを押していた間に ${Math.round(beatsHeld)} 回打ちました。${early ? '（途中でやめました）' : ''}`;
  } else $('endLead').textContent = '課題を行う前に終わりました。';
  const box = $('shapes');
  box.innerHTML = '';
  for (const r of T) {
    const d = document.createElement('div'); d.className = 'shape';
    const cv = document.createElement('canvas'); cv.width = 240; cv.height = 240;
    drawEls(cv.getContext('2d'), 120, 120, unitFor(r.after, 240, 240) * 0.95, r.after);
    const pct = Math.round((r.ratio - 1) * 100);
    d.append(cv);
    d.insertAdjacentHTML('beforeend', `<div>${r.target}秒 → ${f2(r.reproduced)}秒</div>` +
      `<div class="pct">${pct >= 0 ? '+' : '−'}${Math.abs(pct)}%・心拍 ${r.showBeats.toFixed(1)} → ${r.holdBeats.toFixed(1)} 回</div>`);
    box.append(d);
  }
  const fc = $('final'), dpr = Math.min(2, devicePixelRatio || 1);
  fc.width = fc.clientWidth * dpr; fc.height = fc.clientHeight * dpr;
  const fg = fc.getContext('2d');
  fg.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawEls(fg, fc.clientWidth / 2, fc.clientHeight / 2, unitFor(s.els, fc.clientWidth, fc.clientHeight) * 0.95,
          T.length ? T.at(-1).after : s.els);
  $('saveSong').disabled = !s.song;
  $('end').classList.remove('hidden');
  drawChart();
}

$('saveSong').onclick = () => {
  if (!s.song) return;
  const pad = (n) => String(n).padStart(2, '0'), d = new Date(s.t0 ? Date.now() - (performance.now() - s.t0) : Date.now());
  const a = document.createElement('a');
  a.href = URL.createObjectURL(s.song);
  a.download = `時間の残響-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.webm`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

let geom = null;
function drawChart(hover) {
  const cv = $('chart'), dpr = Math.min(2, devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const h = s.hist;
  if (h.length < 2) return;
  const T = Math.max(1, h.at(-1)[0]);
  const vals = h.filter((r) => r[2]).map((r) => r[1]);
  if (!vals.length) return;
  const vmin = Math.min(...vals), vmax = Math.max(...vals), vavg = vals.reduce((a, x) => a + x, 0) / vals.length;
  $('hrSum').innerHTML = `<b>${Math.round(vmin)}〜${Math.round(vmax)}</b> BPM　平均 <b>${Math.round(vavg)}</b> BPM` +
    `　（はじめ ${Math.round(vals[0])} → おわり ${Math.round(vals.at(-1))}）`;
  const lo = Math.floor(vmin - 3), hi = Math.ceil(vmax + 3);
  const m = { l: 44, r: 16, t: 22, b: 28 };
  const X = (t) => m.l + (t / T) * (W - m.l - m.r), Y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  geom = { X, Y, T, m, W, H };
  g.font = '12px "Segoe UI", system-ui, sans-serif';
  // 帯：形が見えていた時間（濃い）と、スペースを押していた時間（薄い）
  for (const r of s.trials) {
    g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(X(r.tShow), m.t, X(r.tShow + r.target) - X(r.tShow), H - m.t - m.b);
    g.fillStyle = 'rgba(255,255,255,0.05)'; g.fillRect(X(r.tHold0), m.t, X(r.tHold1) - X(r.tHold0), H - m.t - m.b);
    g.fillStyle = '#8a8c93'; g.textAlign = 'center'; g.fillText(`${r.i}`, X(r.tShow + r.target / 2), m.t - 6);
  }
  g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 1; g.fillStyle = '#8a8c93'; g.textAlign = 'right';
  const step = hi - lo > 30 ? 10 : 5;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    g.beginPath(); g.moveTo(m.l, Y(v) + 0.5); g.lineTo(W - m.r, Y(v) + 0.5); g.stroke();
    g.fillText(String(v), m.l - 8, Y(v) + 4);
  }
  g.textAlign = 'center';
  const ts = T > 120 ? 30 : T > 40 ? 10 : 5;
  for (let t = 0; t <= T + 0.01; t += ts) g.fillText(`${t}秒`, X(t), H - 8);
  // 心拍の線（下をうっすら塗って、上がり下がりを見やすく）
  const grad = g.createLinearGradient(0, m.t, 0, H - m.b);
  grad.addColorStop(0, 'rgba(209,143,34,0.28)'); grad.addColorStop(1, 'rgba(209,143,34,0)');
  let seg = [];
  const flush = () => {
    if (seg.length > 1) {
      g.fillStyle = grad; g.beginPath(); g.moveTo(X(seg[0][0]), H - m.b);
      for (const r of seg) g.lineTo(X(r[0]), Y(r[1]));
      g.lineTo(X(seg.at(-1)[0]), H - m.b); g.closePath(); g.fill();
      g.strokeStyle = '#e0a03a'; g.lineWidth = 3; g.lineJoin = 'round'; g.beginPath();
      seg.forEach((r, i) => (i ? g.lineTo(X(r[0]), Y(r[1])) : g.moveTo(X(r[0]), Y(r[1]))));
      g.stroke();
    }
    seg = [];
  };
  for (const r of h) { if (!r[2]) flush(); else seg.push(r); }
  flush();
  // いちばん高いところと低いところに印
  const hiR = h.filter((r) => r[2]).reduce((a, r) => (r[1] > a[1] ? r : a)), loR = h.filter((r) => r[2]).reduce((a, r) => (r[1] < a[1] ? r : a));
  g.fillStyle = '#e9e9ea'; g.textAlign = 'center';
  g.fillText(`${Math.round(hiR[1])}`, X(hiR[0]), Y(hiR[1]) - 8);
  g.fillText(`${Math.round(loR[1])}`, X(loR[0]), Y(loR[1]) + 16);
  if (hover) {
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(X(hover[0]) + 0.5, m.t); g.lineTo(X(hover[0]) + 0.5, H - m.b); g.stroke();
    if (hover[2]) { g.fillStyle = '#d18f22'; g.strokeStyle = '#121417'; g.lineWidth = 2; g.beginPath(); g.arc(X(hover[0]), Y(hover[1]), 4.5, 0, Math.PI * 2); g.fill(); g.stroke(); }
  }
}
$('chart').addEventListener('pointermove', (e) => {
  if (!geom) return;
  const { X, T, m, W } = geom, px = e.clientX - e.target.getBoundingClientRect().left, t = ((px - m.l) / (W - m.l - m.r)) * T;
  if (t < 0 || t > T) { $('tip').hidden = true; drawChart(); return; }
  const r = s.hist.reduce((b, row) => (Math.abs(row[0] - t) < Math.abs(b[0] - t) ? row : b));
  drawChart(r);
  const tr = s.trials.find((q) => r[0] >= q.tShow && r[0] <= q.tHold1);
  const tip = $('tip');
  tip.hidden = false;
  tip.textContent = `${r[0].toFixed(1)} 秒\n心拍 ${r[2] ? r[1].toFixed(0) + ' BPM' : '—'}` + (tr ? `\n${tr.i}回目（${tr.target}秒 → ${tr.reproduced.toFixed(2)}秒）` : '');
  const x = X(r[0]);
  tip.style.left = `${x + 12 + 200 > W ? x - 12 - tip.offsetWidth : x + 12}px`;
});
$('chart').addEventListener('pointerleave', () => { $('tip').hidden = true; drawChart(); });
addEventListener('resize', () => { if (s.phase === 'done') drawChart(); });

if (P.has('debug')) window.__echo = { s, music, hr, FIRST, applyResult, drawEls, unitFor, frame };
if (AUTOSTART) begin();
requestAnimationFrame(frame);
