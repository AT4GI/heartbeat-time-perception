// 作品1「時間知覚の揺らぎ」ブラウザ版（artwork/time_fluctuation.py と同じ動き）
// カーソルを上にするほど偽心拍（振動）のテンポが実測心拍より速く（最大 +10%）、画面が緑に。下は遅く（−10%）、赤に。
// 大きい数字「あなたの時計」は 1/(1 + gain × ずれ) 倍で進む。小さい数字は実際の時間。
//
// URL オプション（例: clock/?simulate&seconds=90）
//   simulate   センサーなし（約72 BPMの模擬心拍）
//   gain=0.5   ずれを時計に反映する強さ    ramp=2.5   テンポが変わる速さの上限（%/秒）
//   seconds=60 1回の長さ                    nolog      記録を保存しない
//
// 操作：クリック/スペース＝スタート（最初のクリックでセンサーに接続）、Esc＝ストップ、R＝0に戻す、F11/F＝全画面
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

const hr = new HeartRate({ simulate: SIMULATE, onStatus: showStatus });
const synth = new HeartbeatSynth();

const s = { target: 0, offset: 0, vel: 0, running: false, real: 0, felt: 0 };
let log = null, lastLogged = -1, lastSent = null;
let mouseX = null, curX = null, connecting = false;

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
  if (s.running) return;
  if (!hr.simulate && !hr.connected && !connecting) {
    connecting = true;
    await synth.init();          // クリックの中で音声を有効にしておく
    await hr.connect();
    connecting = false;
    return;                      // 接続したら、次のクリックでスタート
  }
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
}

function reset() { stop(); s.real = 0; s.felt = 0; }

addEventListener('pointermove', (e) => {
  mouseX = e.clientX;
  const h = innerHeight;
  const frac = Math.min(1, Math.max(0, (e.clientY - h * 0.1) / (h * 0.8)));
  s.target = MAX_OFFSET * (1 - 2 * frac);
});
addEventListener('pointerdown', (e) => { if (e.button === 0) start(); });
addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); start(); }
  else if (e.key === 'Escape') stop();
  else if (e.key === 'r' || e.key === 'R') reset();
  else if (e.key === 'f' || e.key === 'F' || e.key === 'F11') {
    e.preventDefault();
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  }
});

const bg = $('bg'), feltEl = $('felt'), realEl = $('real'), dot = $('dot');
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
  if (mouseX !== null) {
    if (curX === null) curX = mouseX;
    curX += (mouseX - curX) * (1 - Math.exp(-dt / CURSOR_X_LAG));
    const y = innerHeight * 0.1 + innerHeight * 0.8 * (1 - s.offset / MAX_OFFSET) / 2;
    dot.style.transform = `translate(${curX}px, ${y}px)`;
    dot.style.visibility = 'visible';
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
