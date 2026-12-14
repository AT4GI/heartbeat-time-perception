// music.js — 作品3の音楽：心拍のテンポで流れるアンビエント（Web Audio だけで鳴らす）
//   ・心拍の音（ドクン）は入れない（2026-12-08、本人）。テンポは、和音の変わる速さ・鐘・フレーズの間隔で感じさせる
//   ・和音：2小節ごとに変わる、ゆっくり立ち上がる和音（D メジャー。Dmaj9 → Bm11 → Gmaj7#11 → Asus）。はじめの版の音色
//   ・鐘：和音の音を高いところで、ときどき鳴らす（課題の間は止める）
//   ・層：時間再生課題を1回終えるたびに、短いフレーズが1つ重なる
//   ・リバーブ：depth 0＝乾いた響き、1＝深く長い響き
// 途切れ（プツプツ）対策（2026-12-08、本人「音が途切れる」）：
//   ・出力のバッファを大きめに（latencyHint 'playback'）
//   ・音の予約を 0.6 秒先までにして、画面の処理で少し止まっても間に合うようにする
//   ・残響は1つ（5秒）にして、深さは響きの量と明るさで変える（2つの長い残響を同時に計算しない）
// テンポは setBpm で変える。拍の間隔は、次の拍から新しいテンポになる（途切れない）

const hz = (m) => 440 * 2 ** ((m - 69) / 12);
const CHORDS = [
  [50, 57, 61, 64, 66],   // Dmaj9
  [47, 54, 57, 62, 64],   // Bm11
  [43, 50, 54, 59, 61],   // Gmaj7#11
  [45, 52, 59, 62, 66],   // Asus2(6)
];
const BASS = [38, 35, 31, 33];
const PENTA = [62, 64, 66, 69, 71, 74, 76, 78, 81, 83];   // D メジャー・ペンタトニック
const LOOKAHEAD = 0.6;

function impulse(ctx, seconds) {
  // 残響の応答（雑音を指数的に減らしたもの）。左右で別の雑音にして広がりを出す
  const n = Math.floor(ctx.sampleRate * seconds), buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      const t = i / ctx.sampleRate;
      d[i] = (Math.random() * 2 - 1) * Math.exp((-6.9 * t) / seconds) * Math.min(1, t / 0.02);
    }
  }
  return buf;
}

export class Ambient {
  constructor() {
    this.ctx = null;
    this.bpm = 72;
    this.running = false;
    this.beat = 0;            // 何拍目か（0 から）
    this.nextTime = 0;
    this.bells = true;        // 鐘を鳴らすか（課題の間は止める）
    this.layers = [];         // 課題ごとに重なるフレーズ
    this.depth = 0.5;
    this.onBeat = null;       // (拍の番号, performance.now 基準の時刻 ms) を受け取る
  }

  async init(sinkId) {
    if (this.ctx) { await this.setSink(sinkId); await this.ctx.resume(); return; }
    const ctx = this.ctx = new AudioContext({ latencyHint: 'playback' });
    await this.setSink(sinkId);
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.02; comp.release.value = 0.4;
    this.master.connect(comp).connect(ctx.destination);
    this.rec = ctx.createMediaStreamDestination();
    comp.connect(this.rec);

    this.dry = ctx.createGain(); this.dry.connect(this.master);
    // 残響：送る量（send）→ 明るさ（tone）→ 残響（5秒）→ 戻す量（wet）
    this.send = ctx.createGain();
    this.tone = ctx.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.Q.value = 0.4;
    const conv = ctx.createConvolver(); conv.buffer = impulse(ctx, 5.0);
    this.wet = ctx.createGain();
    this.send.connect(this.tone).connect(conv).connect(this.wet).connect(this.master);
    this.setDepth(this.depth, 0.01);
    this.timer = setInterval(() => this.schedule(), 50);
    await ctx.resume();
  }

  async setSink(sinkId) {
    if (!this.ctx || sinkId === undefined || !this.ctx.setSinkId) return;
    try { await this.ctx.setSinkId(sinkId || ''); } catch (e) { console.warn('[音楽] 出力先を変えられません', e); }
  }

  // リバーブの深さ（0〜1）。sec 秒かけてなめらかに変える。深いほど響きが多く、明るく長く聞こえる
  setDepth(d, sec = 3) {
    this.depth = Math.min(1, Math.max(0, d));
    const t = this.ctx.currentTime;
    this.wet.gain.setTargetAtTime(0.12 + 1.1 * this.depth, t, sec / 3);
    this.tone.frequency.setTargetAtTime(900 + 5000 * this.depth, t, sec / 3);
  }

  setBpm(bpm) { this.bpm = Math.min(140, Math.max(45, bpm)); }

  start() {
    if (this.running) return;
    this.running = true;
    this.beat = 0;
    this.layers = [];
    this.bells = true;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(0.0001, t);
    this.master.gain.exponentialRampToValueAtTime(0.9, t + 3);
    this.nextTime = t + 0.2;
  }

  fadeOut(sec = 6) {
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), t);
    this.master.gain.exponentialRampToValueAtTime(0.0001, t + sec);
    setTimeout(() => { this.running = false; }, sec * 1000);
  }

  // 試し鳴らし（準備の画面）：和音を1つ
  preview() {
    const t = this.ctx.currentTime + 0.1;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(0.9, t);
    CHORDS[0].forEach((m) => this.pad(hz(m), t, 2.5));
    this.bell(hz(CHORDS[0][4] + 12), t + 0.4, 0.8);
  }

  // ------------------------------------------------------------ 音のもと
  out(node, sendAmt) {
    node.connect(this.dry);
    if (sendAmt > 0) { const g = this.ctx.createGain(); g.gain.value = sendAmt; node.connect(g).connect(this.send); }
  }

  env(g, t, a, hold, r, peak) {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setValueAtTime(peak, t + a + hold);
    g.gain.setTargetAtTime(0, t + a + hold, r / 4);
  }

  pad(f, t, dur) {
    const ctx = this.ctx, g = ctx.createGain(), lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.3;
    lp.frequency.setValueAtTime(450, t); lp.frequency.linearRampToValueAtTime(900, t + dur * 0.6);
    for (const det of [-7, 6]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      o.connect(lp); o.start(t); o.stop(t + dur + 4);
    }
    lp.connect(g);
    this.env(g, t, Math.min(1.8, dur * 0.4), dur * 0.5, 3.0, 0.022);
    this.out(g, 0.5);
  }

  bass(f, t, dur) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = f;
    o.connect(g); o.start(t); o.stop(t + dur + 3);
    this.env(g, t, 0.8, dur * 0.6, 2.0, 0.10);
    this.out(g, 0.2);
  }

  bell(f, t, amp = 1) {
    const ctx = this.ctx, g = ctx.createGain();
    for (const [mul, a] of [[1, 1], [2.76, 0.28], [5.4, 0.08]]) {
      const o = ctx.createOscillator(), og = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f * mul; og.gain.value = a;
      o.connect(og).connect(g); o.start(t); o.stop(t + 5);
    }
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.045 * amp, t + 0.004);
    g.gain.setTargetAtTime(0, t + 0.01, 0.7);
    this.out(g, 0.85);
  }

  pluck(f, t, layer) {
    // 層の音：長く感じた回ほど暗く長く、短く感じた回ほど明るく短い
    const ctx = this.ctx, o = ctx.createOscillator(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.value = f;
    lp.type = 'lowpass'; lp.frequency.value = layer.bright; lp.Q.value = 0.5;
    o.connect(lp).connect(g); o.start(t); o.stop(t + layer.decay * 2 + 1);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.06, t + 0.01);
    g.gain.setTargetAtTime(0, t + 0.02, layer.decay / 3);
    this.out(g, layer.send);
  }

  // 課題を1回終えるたびに呼ぶ。ratio＝再現した長さ÷本来の長さ、depth＝その回の響きの深さ
  addLayer(ratio, depth) {
    const lean = Math.max(-1, Math.min(1, (ratio - 1) / 0.2));
    const n = this.layers.length;
    const slots = [[0, 3, 6], [1, 4], [2, 5, 7], [0, 2, 4, 6], [3, 7], [1, 5, 6]][n % 6];
    const base = (n * 2) % (PENTA.length - 4);
    const notes = slots.map((_, i) => PENTA[base + ((i * 2 + n) % 4)] + (lean > 0 ? -12 : 0));
    this.layers.push({
      slots, notes,
      bright: lean > 0 ? 900 + 500 * (1 - lean) : 2200 + 2500 * -lean,
      decay: lean > 0 ? 2.5 + 2 * lean : 0.8 + 0.7 * (1 + lean),
      send: 0.15 + 0.85 * depth,
    });
  }

  // ------------------------------------------------------------ 拍の予約
  schedule() {
    if (!this.running) return;
    const ctx = this.ctx;
    while (this.nextTime < ctx.currentTime + LOOKAHEAD) {
      if (this.nextTime < ctx.currentTime - 0.05) this.nextTime = ctx.currentTime + 0.05;   // 裏に回って遅れたときは飛ばす
      const t = this.nextTime, b = this.beat, spb = 60 / this.bpm;
      const bar = Math.floor(b / 4), inBar = b % 4;
      if (inBar === 0 && bar % 2 === 0) {
        const c = (bar / 2) % 4;
        CHORDS[c].forEach((m) => this.pad(hz(m), t, spb * 8));
        this.bass(hz(BASS[c]), t, spb * 8);
      }
      if (this.bells && Math.random() < 0.3 + 0.06 * this.layers.length) {
        const c = Math.floor(bar / 2) % 4, tones = CHORDS[c];
        const m = tones[1 + Math.floor(Math.random() * 4)] + 24;
        this.bell(hz(m), t + (Math.random() < 0.4 ? spb / 2 : 0), 0.7 + Math.random() * 0.5);
      }
      const pos = b % 8;
      for (const L of this.layers) {
        const i = L.slots.indexOf(pos);
        if (i >= 0) this.pluck(hz(L.notes[i]), t, L);
      }
      if (this.onBeat) {
        // 画面・振動は、実際に音が耳に届く時刻に合わせる（出力の遅れを足す）
        const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
        const ms = performance.now() + (t - ctx.currentTime + lat) * 1000, cb = this.onBeat;
        setTimeout(() => cb(b, ms), Math.max(0, ms - performance.now()));
      }
      this.beat++;
      this.nextTime += spb;
    }
  }

  // 録音（曲を持ち帰るため）
  startRecording() {
    this.chunks = [];
    const type = ['audio/webm;codecs=opus', 'audio/webm', ''].find((m) => !m || MediaRecorder.isTypeSupported(m));
    this.recorder = new MediaRecorder(this.rec.stream, type ? { mimeType: type } : undefined);
    this.recorder.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.recorder.start(1000);
  }
  stopRecording() {
    return new Promise((resolve) => {
      if (!this.recorder || this.recorder.state === 'inactive') { resolve(null); return; }
      this.recorder.onstop = () => resolve(new Blob(this.chunks, { type: this.recorder.mimeType || 'audio/webm' }));
      this.recorder.stop();
    });
  }
}
