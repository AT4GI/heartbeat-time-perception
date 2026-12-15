// 心拍ノブ（アイデア用の試作ツール）
// 心拍計（HW706）で心拍を測り、その心拍 ×（1 + ずらし%）のテンポで Woojer に振動（偽の心拍）を流す。
// ずらし方はノブ・数字入力・ボタン・キーで変えられる。安全のため ±50% で止める。
// 振動の波形は実験と同じ（common/heart.js の HeartbeatSynth）。記録は保存しない。
//
// URL オプション：simulate（センサーなし、約72 BPMの模擬心拍）
import { HeartRate, HeartbeatSynth, params } from '../common/heart.js';

const P = params();
const SIMULATE = P.has('simulate');
const LIMIT = 50;                  // ずらせる範囲（±%）
const SMOOTH_RATE = 2;             // 「ゆっくり変える」ときの速さ（%/秒）
const VIB_RANGE = [30, 180];       // 振動が鳴るテンポの範囲（HeartbeatSynth と同じ）
const SWEEP = 135;                 // ノブの回る角度（片側, 度）
const MASTER = 0.9;                // 振動の出力ゲイン（実験と同じ値が 100%）

const $ = (id) => document.getElementById(id);
const hr = new HeartRate({ simulate: SIMULATE });
const synth = new HeartbeatSynth();

const s = {
  target: 0,        // 選んでいるずらし方（%）
  applied: 0,       // 振動に使っているずらし方（%）。「ゆっくり変える」のときは target を追いかける
  playing: false,
  held: null,       // 「基準の心拍を止める」ときの心拍
  heartPhase: 0,
  gain: 1,
};

// ------------------------------------------------------------ 心拍計
let connecting = false;
$('hrConnect').onclick = async () => {
  if (connecting) return;
  connecting = true; updateHr();
  const ok = await hr.connect();
  connecting = false;
  $('hrHint').hidden = ok;
  if (!ok) $('hrHint').textContent = hr.statusText;
  updateHr();
};
function hrView() {
  const now = performance.now();
  if (SIMULATE) return { cls: 'good', text: '✓ 模擬心拍で試しています' };
  if (connecting) return { cls: '', text: '一覧から HW706 を選んでください…' };
  if (hr.reconnecting) return { cls: 'warn', text: '接続が切れたので、つなぎ直しています…（直前の値で続けます）' };
  if (!hr.connected) return hr.everConnected ? { cls: 'warn', text: '接続が切れました。もう一度「接続する」を押してください' }
                                             : { cls: '', text: 'まだつながっていません（今は 72 BPM として動きます）' };
  if (hr.receiving()) return { cls: 'good', text: '✓ つながっています' };
  if (now - hr.lastRaw < 4000) return { cls: 'warn', text: '心拍を測れていません。肌にぴったり着け直してください' };
  if (now - hr.connectedAt < 10000) return { cls: '', text: 'つながりました。心拍が届くのを待っています…' };
  return { cls: 'warn', text: '心拍が届きません。HW706 の画面に心拍が出ているか確かめてください' };
}
function updateHr() {
  const v = hrView();
  $('hrState').className = `state ${v.cls}`;
  $('hrState').textContent = v.text;
  $('hrConnect').textContent = hr.connected ? 'つなぎ直す' : '接続する';
  $('hrConnect').disabled = connecting || SIMULATE;
}
setInterval(updateHr, 300);
updateHr();

// ------------------------------------------------------------ ずらし方（±50% で止める）
const clamp = (v) => Math.max(-LIMIT, Math.min(LIMIT, v));
const round = (v) => Math.round(v * 2) / 2;   // 0.5% きざみ
let noteTimer;
function note(text) {
  $('note').textContent = text;
  clearTimeout(noteTimer);
  if (text) noteTimer = setTimeout(() => { $('note').textContent = ''; }, 3000);
}
function setTarget(v, { fromInput = false } = {}) {
  if (!Number.isFinite(v)) return;
  const c = clamp(round(v));
  if (Math.abs(v) > LIMIT) note(`安全のため ±${LIMIT}% までです`);
  s.target = c;
  if (!$('smooth').checked) s.applied = c;
  if (!fromInput || c !== +$('pctInput').value) $('pctInput').value = c;
  drawKnob();
}
const fmt = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(Number.isInteger(v) ? 0 : 1) + '%';

$('pctInput').addEventListener('change', () => setTarget(+$('pctInput').value, { fromInput: true }));
$('pctInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { setTarget(+$('pctInput').value, { fromInput: true }); e.target.blur(); } });
document.querySelectorAll('.steps button').forEach((b) => {
  b.onclick = () => setTarget(b.dataset.set !== undefined ? +b.dataset.set : s.target + +b.dataset.add);
});
$('smooth').onchange = () => { if (!$('smooth').checked) s.applied = s.target; };
$('hold').onchange = () => { s.held = $('hold').checked ? hr.current() : null; };

// ------------------------------------------------------------ ノブ
const knob = $('knob');
const R = 100;
const pt = (deg, r = R) => { const a = (deg * Math.PI) / 180; return [r * Math.sin(a), -r * Math.cos(a)]; };
function arcPath(a0, a1) {
  if (Math.abs(a1 - a0) < 0.01) return '';
  const [x0, y0] = pt(a0), [x1, y1] = pt(a1);
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0, sweep = a1 > a0 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${R} ${R} 0 ${large} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
(function buildTicks() {
  const g = $('ticks');
  let html = '';
  for (let v = -LIMIT; v <= LIMIT; v += 10) {
    const a = (v / LIMIT) * SWEEP, major = v % 25 === 0 || v === 0;
    const [x0, y0] = pt(a, 88), [x1, y1] = pt(a, major ? 82 : 85);
    html += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="#4a4e56" stroke-width="2"/>`;
  }
  for (const v of [-50, -25, 0, 25, 50]) {
    const [x, y] = pt((v / LIMIT) * SWEEP, 119);
    html += `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" font-size="11" fill="#7d8087">${v > 0 ? '+' + v : v}</text>`;
  }
  g.innerHTML = html;
  $('track').setAttribute('d', arcPath(-SWEEP, SWEEP));
})();
function drawKnob() {
  const a = (s.target / LIMIT) * SWEEP;
  $('arc').setAttribute('d', arcPath(0, a));
  $('pointer').setAttribute('transform', `rotate(${a})`);
  $('knobVal').textContent = fmt(s.target);
  $('knobSub').textContent = s.target === 0 ? '心拍と同じ' : s.target > 0 ? '心拍より速い' : '心拍より遅い';
  knob.setAttribute('aria-valuenow', s.target);
}
let drag = null;
knob.addEventListener('pointerdown', (e) => {
  knob.setPointerCapture(e.pointerId);
  knob.focus();
  drag = { y: e.clientY, v: s.target };
});
knob.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const perPx = e.shiftKey ? 0.05 : 0.25;          // 400px で端から端まで（Shift なら 5 倍細かく）
  setTarget(drag.v + (drag.y - e.clientY) * perPx);
  if (e.shiftKey) { drag = { y: e.clientY, v: s.target }; }
});
const endDrag = () => { drag = null; };
knob.addEventListener('pointerup', endDrag);
knob.addEventListener('pointercancel', endDrag);
knob.addEventListener('dblclick', () => setTarget(0));
knob.addEventListener('wheel', (e) => {
  e.preventDefault();
  setTarget(s.target + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 5 : 1));
}, { passive: false });
drawKnob();

// ------------------------------------------------------------ 振動
async function play() {
  await synth.init();
  synth.master.gain.value = MASTER * s.gain;
  synth.onBeat = (ms) => hit('orbVib', ms);
  synth.start(vibBpm().actual / 60);
  s.playing = true;
  lastSent = null;
  $('playBtn').textContent = '振動を止める';
  $('playBtn').classList.add('on');
}
function stop() {
  synth.stop();
  s.playing = false;
  $('playBtn').textContent = '振動を流す';
  $('playBtn').classList.remove('on');
}
$('playBtn').onclick = () => (s.playing ? stop() : play());

$('gain').oninput = () => {
  s.gain = +$('gain').value / 100;
  $('gainVal').textContent = `${$('gain').value}%`;
  if (synth.master) synth.master.gain.setTargetAtTime(MASTER * s.gain, synth.ctx.currentTime, 0.05);
};

function baseBpm(dt = 0) {
  const live = hr.current(dt);
  return s.held ?? live;
}
function vibBpm(dt = 0) {
  const want = baseBpm(dt) * (1 + s.applied / 100);
  const actual = Math.max(VIB_RANGE[0], Math.min(VIB_RANGE[1], want));
  return { want, actual };
}

function hit(id, ms = performance.now()) {
  const el = $(id);
  setTimeout(() => {
    el.classList.add('hit');
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('hit')));
  }, Math.max(0, ms - performance.now()));
}

// ------------------------------------------------------------ キー
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.key !== 'Escape') return;
  if (e.code === 'Space') { e.preventDefault(); s.playing ? stop() : play(); }
  else if (e.key === 'Escape') stop();
  else if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); setTarget(s.target + (e.shiftKey ? 5 : 1)); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); setTarget(s.target - (e.shiftKey ? 5 : 1)); }
  else if (e.key === '0') setTarget(0);
});

// ------------------------------------------------------------ 毎フレーム
let prev = performance.now(), lastSent = null;
function frame(now) {
  const dt = Math.min(0.25, (now - prev) / 1000);
  prev = now;

  // 「ゆっくり変える」：選んだ値へ 1 秒に 2% まで近づける
  if ($('smooth').checked && s.applied !== s.target) {
    const d = s.target - s.applied, maxStep = SMOOTH_RATE * dt;
    s.applied = Math.abs(d) <= maxStep ? s.target : s.applied + Math.sign(d) * maxStep;
  }

  const base = baseBpm(dt);
  const v = vibBpm();

  // 心拍の目安の拍（心拍計は拍の瞬間を送らないので、BPM から作る）
  s.heartPhase += (dt * base) / 60;
  if (s.heartPhase >= 1) { s.heartPhase -= Math.floor(s.heartPhase); hit('orbHeart'); }

  if (s.playing) {
    const rate = v.actual / 60;
    if (!lastSent || Math.abs(rate - lastSent[0]) > 0.002 || now - lastSent[1] > 1000) {
      synth.setRate(rate);
      lastSent = [rate, now];
    }
  }

  $('hrBpm').textContent = Math.round(base);
  $('hrSub').innerHTML = s.held != null
    ? `基準を ${Math.round(s.held)} BPM で止めています<br>（今の心拍 ${Math.round(hr.current())} BPM）`
    : '心拍計の値から作った目安の拍<br>（本当の拍の瞬間ではありません）';
  $('vibBpm').textContent = v.actual.toFixed(1);
  const pctNow = s.applied;
  let sub = s.playing ? `心拍 ${fmt(Math.round(pctNow * 10) / 10)}` : '止まっています';
  if (s.playing && $('smooth').checked && s.applied !== s.target) sub += `<br>（${fmt(s.target)} に向かっています）`;
  if (Math.abs(v.want - v.actual) > 0.05) sub += `<br><span style="color:#f0b360">${v.want.toFixed(0)} BPM は鳴らせないので ${v.actual} BPM で止めています</span>`;
  $('vibSub').innerHTML = sub;

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

if (P.has('debug')) window.__pulse = { s, hr, synth, setTarget, frame };
