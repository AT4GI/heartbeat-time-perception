// 作品1「時間知覚の揺らぎ」ブラウザ版（artwork/time_fluctuation.py と同じ動き）
// カーソルを上にするほど偽心拍（振動）のテンポが実測心拍より速く（最大 +10%）、画面が緑に。下は遅く（−10%）、赤に。
// 大きい数字「あなたの時計」は 1/(1 + gain × ずれ) 倍で進む。小さい数字は実際の時間。
//
// URL オプション（例: clock/?simulate&seconds=90）
//   simulate   センサーなし（約72 BPMの模擬心拍）
//   gain=0.5   ずれを時計に反映する強さ    ramp=2.5   テンポが変わる速さの上限（%/秒）
//   seconds=60 1回の長さ                    nolog      記録を保存しない
//
// 流れ：準備の画面（作品の説明・やり方、①振動を試す ②心拍計をつなぐ）→「はじめる」→ クリック/スペースでスタート → 60秒でおわりの画面
// マウスの高さ＝選んでいる速さ（白い輪。すぐ動く）、白い丸＝いまの振動の速さ（テンポは急に変えられないので、輪をゆっくり追う）
// 操作：クリック/スペース＝スタート、Esc＝やめる、R＝0に戻す、F11/F＝全画面
import { HeartRate, HeartbeatSynth, CsvLog, params } from '../common/heart.js';

const P = params();
const SIMULATE = P.has('simulate');
const GAIN = P.num('gain', 0.5);
const RAMP = P.num('ramp', 2.5) / 100;
const LIMIT = P.num('seconds', 60);
const NOLOG = P.has('nolog');

const MAX_OFFSET = 0.10;
const SPRING = 5.0, EASE_SEC = 0.6, CURSOR_X_LAG = 0.05;
const BASE = [18, 20, 23], GREEN = [24, 128, 64], RED = [150, 30, 30];

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
let statusTimer;
function showStatus(text) {
  statusEl.textContent = text;
  statusEl.classList.add('show');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => statusEl.classList.remove('show'), 4000);
}

let phase = 'setup';   // setup → ready → run → end
const hr = new HeartRate({ simulate: SIMULATE, onStatus: (t) => { if (phase !== 'setup') showStatus(t); } });
const synth = new HeartbeatSynth();

// ------------------------------------------------------------ 準備の画面
let vibOk = false, connecting = false;
$('vibTest').onclick = async () => {
  await synth.init();
  synth.start(72 / 60);
  $('vibState').textContent = '振動しています…'; $('vibState').className = 'state';
  setTimeout(() => { synth.stop(); $('vibAsk').hidden = false; $('vibState').textContent = ''; }, 3500);
};
$('vibYes').onclick = () => {
  vibOk = true;
  $('vibAsk').hidden = true; $('vibHint').hidden = true;
  $('vibState').textContent = '✓ 振動を確かめました'; $('vibState').className = 'state good';
  $('stepVib').classList.add('ok'); $('vibTest').textContent = 'もう一度試す';
};
$('vibNo').onclick = () => {
  vibOk = false;
  $('vibAsk').hidden = true; $('vibHint').hidden = false;
  $('vibState').textContent = '次を確かめて、もう一度試してください'; $('vibState').className = 'state warn';
  $('stepVib').classList.remove('ok'); $('vibTest').textContent = 'もう一度試す';
};
$('hrConnect').onclick = async () => {
  if (connecting) return;
  connecting = true; updateSetup();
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
  if (!hr.connected) return hr.everConnected ? { cls: 'warn', text: '接続が切れました。もう一度「接続する」を押してください', ok: false }
                                             : { cls: '', text: 'まだつながっていません', ok: false };
  if (hr.receiving()) return { cls: 'good', text: '✓ つながっています', ok: true, heart: true };
  if (now - hr.lastRaw < 4000) return { cls: 'warn', text: 'つながっていますが、心拍を測れていません。腕に肌がぴったり触れるように着け直してください', ok: false };
  if (now - hr.connectedAt < 10000) return { cls: '', text: 'つながりました。心拍が届くのを待っています…', ok: false };
  return { cls: 'warn', text: '心拍が届きません。HW706 の画面に心拍が出ているか確かめてください', ok: false };
}
function updateSetup() {
  if (phase !== 'setup') return;
  const v = hrView(), el = $('hrState');
  el.className = `state ${v.cls}`;
  el.innerHTML = v.heart
    ? `${v.text}　<span class="heart beat" style="--period:${(60 / hr.current()).toFixed(2)}s">♥</span>${Math.round(hr.current())} BPM`
    : v.text;
  $('stepHr').classList.toggle('ok', v.ok);
  $('hrConnect').textContent = hr.connected ? 'つなぎ直す' : '接続する';
  $('hrConnect').disabled = connecting || SIMULATE;
  $('startBtn').disabled = !v.ok;
  $('goNote').textContent = !v.ok ? '心拍計がつながると押せます' : !vibOk ? '振動の確認がまだです（確かめずに始めることもできます）' : '';
}
setInterval(updateSetup, 300);
updateSetup();

function toReady() {
  phase = 'ready';
  s.real = 0; s.felt = 0;
  $('setup').classList.add('hidden'); $('end').classList.add('hidden');
  $('ready').textContent = `クリックかスペースで始まります（${LIMIT}秒）`;
  $('ready').hidden = false;
  document.body.classList.add('playing');
}
$('startBtn').onclick = async () => { await synth.init(); toReady(); };
$('againBtn').onclick = () => toReady();
$('backBtn').onclick = () => {
  phase = 'setup';
  $('end').classList.add('hidden'); $('setup').classList.remove('hidden');
  document.body.classList.remove('playing');
  updateSetup();
};
function showEnd() {
  phase = 'end';
  document.body.classList.remove('playing');
  const diff = s.felt - s.real;
  $('endNums').innerHTML = `実際の時間<b>${s.real.toFixed(1)}</b>秒　あなたの時計<b>${s.felt.toFixed(1)}</b>秒`;
  $('endNote').textContent = Math.abs(diff) < 0.15 ? 'あなたの時計は、実際の時間とほぼ同じだけ進みました。'
    : `あなたの時計は、実際の時間より ${Math.abs(diff).toFixed(1)} 秒 ${diff > 0 ? '先に進みました（振動を遅くしていた時間が長かった）' : '遅れました（振動を速くしていた時間が長かった）'}。`;
  $('end').classList.remove('hidden');
}

const s = { target: 0, offset: 0, vel: 0, running: false, real: 0, felt: 0 };
let log = null, lastLogged = -1, lastSent = null;
let mouseX = null, mouseY = null, curX = null;

function background(offset) {
  const k = Math.min(1, Math.abs(offset) / MAX_OFFSET);
  const to = offset > 0 ? GREEN : RED;
  return `rgb(${BASE.map((b, i) => Math.round(b + (to[i] - b) * k)).join(',')})`;
}

function step(dt) {
  const d = Math.min(dt, 0.05);
  const accMax = RAMP / EASE_SEC;
  let acc = SPRING ** 2 * (s.target - s.offset) - 2 * SPRING * s.vel;
  acc = Math.max(-accMax, Math.min(accMax, acc));
  const vLim = Math.min(RAMP, Math.sqrt(2 * accMax * Math.abs(s.target - s.offset)));
  s.vel = Math.max(-vLim, Math.min(vLim, s.vel + acc * d));
  s.offset = Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, s.offset + s.vel * d));
  if (s.running) {
    s.real += dt;
    s.felt += dt / (1 + GAIN * s.offset);
  }
}

async function start() {
  if (s.running || phase !== 'ready') return;
  phase = 'run';
  $('ready').hidden = true;
  await synth.init();
  if (s.real > 0) { s.real = 0; s.felt = 0; }
  s.running = true;
  lastSent = null;
  if (!NOLOG) {
    log = new CsvLog(`art${SIMULATE ? '_simulate' : ''}`,
      ['real_sec', 'felt_sec', 'target_offset', 'offset', 'clock_rate', 'measured_bpm', 'vibration_bpm', 'gain']);
    lastLogged = -1;
  }
  synth.start((hr.current() * (1 + s.offset)) / 60);
}

function stop() {
  if (!s.running) return;
  s.running = false;
  synth.stop();
  if (log) { log.download(); log = null; }
  showEnd();
}

function reset() { if (s.running) { s.running = false; synth.stop(); log = null; } if (phase !== 'setup') toReady(); }

addEventListener('pointermove', (e) => {
  mouseX = e.clientX; mouseY = e.clientY;
  const h = innerHeight;
  const frac = Math.min(1, Math.max(0, (e.clientY - h * 0.1) / (h * 0.8)));
  s.target = MAX_OFFSET * (1 - 2 * frac);
});
addEventListener('pointerdown', (e) => { if (e.button === 0 && phase === 'ready') start(); });
addEventListener('keydown', (e) => {
  if (e.code === 'Space') { if (phase === 'ready') { e.preventDefault(); start(); } }
  else if (e.key === 'Escape') stop();
  else if (e.key === 'r' || e.key === 'R') reset();
  else if (e.key === 'f' || e.key === 'F' || e.key === 'F11') {
    e.preventDefault();
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  }
});

const bg = $('bg'), feltEl = $('felt'), realEl = $('real'), dot = $('dot'), aim = $('aim'), vibNow = $('vibNow');
let prev = performance.now();
function frame(now) {
  const dt = Math.min(0.25, (now - prev) / 1000);
  prev = now;
  step(dt);
  const bpm = hr.current(dt);
  const vibBpm = bpm * (1 + s.offset);
  if (s.running) {
    const rate = vibBpm / 60;
    if (!lastSent || Math.abs(rate - lastSent[0]) > 0.005 || now - lastSent[1] > 1000) {
      synth.setRate(rate);
      lastSent = [rate, now];
    }
    if (log && s.real - lastLogged >= 0.1) {
      lastLogged = s.real;
      log.add([s.real.toFixed(3), s.felt.toFixed(3), s.target.toFixed(4), s.offset.toFixed(4),
               (1 / (1 + GAIN * s.offset)).toFixed(4), bpm.toFixed(1), vibBpm.toFixed(2), GAIN]);
    }
    if (s.real >= LIMIT) stop();
  }
  bg.style.background = background(s.offset);
  feltEl.textContent = s.felt.toFixed(3);
  realEl.textContent = s.real.toFixed(3);
  const pct = Math.round(s.offset * 100);
  vibNow.innerHTML = `胸の振動 <b>${Math.round(vibBpm)}</b> BPM（${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct)}%）<br>あなたの心拍 ${Math.round(bpm)} BPM`;
  if (mouseX !== null) {
    // 白い輪＝マウスで選んでいる速さ（すぐ動く）
    const ty = innerHeight * 0.1 + innerHeight * 0.8 * (1 - s.target / MAX_OFFSET) / 2;
    aim.style.transform = `translate(${mouseX}px, ${ty}px)`;
    aim.style.visibility = 'visible';
    if (curX === null) curX = mouseX;
    curX += (mouseX - curX) * (1 - Math.exp(-dt / CURSOR_X_LAG));
    const y = innerHeight * 0.1 + innerHeight * 0.8 * (1 - s.offset / MAX_OFFSET) / 2;
    dot.style.transform = `translate(${curX}px, ${y}px)`;
    dot.style.visibility = 'visible';
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
