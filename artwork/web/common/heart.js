// heart.js — ブラウザ版の作品で共通に使う部品
//   HeartRate      : 心拍センサー（HW706 など、標準の Heart Rate Service）を Web Bluetooth で受信。simulate では模擬値
//   HeartbeatSynth : 実験・作品用 SuperCollider パッチ（\fakeHeartbeat / \artHeartbeat）と同じ波形を Web Audio で鳴らす
//   CsvLog         : 体験の記録を CSV にしてダウンロードする（名前は記録しない）

export const VALID_BPM = [40, 180];   // 範囲外（装着不良の 0 など）は無視して直前の値を使う

// ------------------------------------------------------------------ 心拍
export class HeartRate {
  constructor({ simulate = false, onStatus = () => {} } = {}) {
    this.simulate = simulate;
    this.onStatus = onStatus;
    this.bpm = 72;
    this.connected = false;
    this.lastNotify = 0;      // 正しい心拍（40〜180）が最後に届いた時刻
    this.lastRaw = 0;         // 何かしらの値が最後に届いた時刻（装着不良の 0 も含む）
    this.connectedAt = 0;
    this.everConnected = false;
    this.device = null;
    this.ch = null;
    this.reconnecting = false;
    this.stats = { raw: 0, valid: 0, invalid: 0, lastInvalid: null, disconnects: 0, gaps: [] };
    this.t0 = performance.now();
    this.simPull = null;       // 模擬心拍を引き寄せる関数（作品2のデモ用。null なら引き寄せない）
    this.simBpm = 72;
    this.status(simulate ? '模擬心拍（センサーなし）' : 'クリックでセンサーに接続');
  }

  status(text) { this.statusText = text; this.onStatus(text); console.log('[心拍]', text); }

  // ユーザーの操作（クリックなど）の中で呼ぶ必要がある（センサーを選ぶ画面を出すため）
  async connect() {
    if (this.simulate || this.connected) return true;
    if (!navigator.bluetooth) {
      this.status('このブラウザは Web Bluetooth 非対応（Chrome / Edge を使う）。72 BPM で続行');
      return false;
    }
    try {
      this.status('センサーを選んでください…');
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: ['heart_rate'] }, { namePrefix: 'HW706' }],
        optionalServices: ['heart_rate'],
      });
      if (this.device !== device) {
        this.device = device;
        device.addEventListener('gattserverdisconnected', () => this.onDisconnect());
      }
      await this.attach(3);
      return true;
    } catch (e) {
      this.status(`センサーに接続できませんでした（72 BPM で続行）: ${e.message}`);
      return false;
    }
  }

  // 選んだセンサーにつなぎ、心拍の通知を受け取り始める（一度選んだセンサーなら、クリックなしでつなぎ直せる）
  async attach(tries) {
    let lastErr;
    for (let attempt = 1; attempt <= tries; attempt++) {   // Windows では接続直後に失敗することがある
      try {
        const server = await this.device.gatt.connect();
        const service = await server.getPrimaryService('heart_rate');
        const ch = await service.getCharacteristic('heart_rate_measurement');
        if (this.ch !== ch) {
          this.ch = ch;
          ch.addEventListener('characteristicvaluechanged', (e) => this.onNotify(e.target.value));
        }
        await ch.startNotifications();
        this.connected = true;
        this.everConnected = true;
        this.connectedAt = performance.now();
        this.status(`${this.device.name || 'センサー'} 接続中`);
        return;
      } catch (e) {
        lastErr = e;
        this.status(`接続失敗（${attempt}/${tries}）: ${e.message}`);
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    throw lastErr;
  }

  // 接続が切れたら、自動でつなぎ直す（その間は直前の値で続ける）
  async onDisconnect() {
    this.connected = false;
    this.stats.disconnects++;
    if (this.reconnecting) return;
    this.reconnecting = true;
    this.status('センサーとの接続が切れました。つなぎ直しています…（直前の値で続行）');
    while (!this.connected) {
      try { await this.attach(1); } catch { await new Promise((r) => setTimeout(r, 1000)); }
    }
    this.reconnecting = false;
  }

  onNotify(view) {
    const flags = view.getUint8(0);
    const bpm = flags & 0x01 ? view.getUint16(1, true) : view.getUint8(1);
    const now = performance.now();
    const st = this.stats;
    if (this.lastRaw) {
      const gap = now - this.lastRaw;
      st.gaps.push([now, gap]);
      while (st.gaps.length && st.gaps[0][0] < now - 60000) st.gaps.shift();
    }
    this.lastRaw = now;
    st.raw++;
    if (bpm >= VALID_BPM[0] && bpm <= VALID_BPM[1]) {
      this.bpm = bpm;
      this.lastNotify = now;
      st.valid++;
    } else {
      st.invalid++;
      st.lastInvalid = bpm;
    }
  }

  // 受け取りの様子（途切れの原因を見分けるため）。直近1分の、通知の間隔の平均と最大
  diag() {
    const st = this.stats, g = st.gaps.map((x) => x[1]);
    const avg = g.length ? g.reduce((a, b) => a + b, 0) / g.length / 1000 : NaN;
    const max = g.length ? Math.max(...g) / 1000 : NaN;
    const since = this.lastRaw ? (performance.now() - this.lastRaw) / 1000 : NaN;
    return { ...st, gaps: undefined, avg, max, since };
  }

  // 正しい心拍が、直近 withinMs ミリ秒以内に届いているか（HW706 は数秒あくことがあるので、既定は 8 秒）
  receiving(withinMs = 8000) {
    return this.simulate || (this.connected && performance.now() - this.lastNotify < withinMs);
  }

  // 今の心拍（BPM）。dt は前回からの秒数（模擬心拍の引き寄せに使う）
  current(dt = 0) {
    if (!this.simulate) return this.bpm;
    const t = (performance.now() - this.t0) / 1000;
    let base = 72 + 2 * Math.sin(t / 9) + 1 * Math.sin(t / 3.7);
    if (this.simPull) {
      // デモ用：模擬心拍がゆっくり人工の心拍へ引き寄せられる（実際にそうなるという意味ではない）
      const target = this.simPull();
      this.simBpm += (target - this.simBpm) * Math.min(1, dt / 40);
      base += this.simBpm - 72;
    }
    return base;
  }
}

// ------------------------------------------------------------------ 振動（偽心拍）
// SuperCollider の SynthDef と同じ：1拍 = 65 Hz（Env.perc 0.005/0.20, 振幅1.0）と 0.18 秒後の 90 Hz（0.005/0.10, 振幅0.7）
// → 合計に drive 2.0 を掛けて tanh → LPF 150 Hz → 出力ゲイン 0.9。Woojer は音声出力として振動するので、
// Windows の既定の出力を Woojer にしておけばそのまま振動になる。
const SC_PARAMS = { amp: 0.9, freq1: 65, freq2: 90, delay: 0.18, amp1: 1.0, amp2: 0.7, drive: 2.0, lpf: 150 };

function envCurve(attack, release, n = 256) {
  // SC の Env.perc（curve -4）を Float32Array で近似
  const total = attack + release, out = new Float32Array(n);
  const seg = (x, c) => (1 - Math.exp(c * x)) / (1 - Math.exp(c));
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * total;
    out[i] = t < attack ? seg(t / attack, -4) : 1 - seg((t - attack) / release, -4);
  }
  return out;
}

export class HeartbeatSynth {
  constructor() {
    this.ctx = null;
    this.rate = 1.2;          // 拍/秒
    this.running = false;
    this.nextBeat = 0;
    this.onBeat = null;       // 拍の時刻（performance.now 基準, ms）を受け取るコールバック
  }

  // ユーザーの操作の中で呼ぶ（ブラウザは操作なしに音を出せない）
  // sinkId を渡すと、その出力先（例：Woojer）から出す（作品3で、音楽と振動の出力先を分けるため）
  async init(sinkId) {
    if (this.ctx) { await this.setSink(sinkId); await this.ctx.resume(); return; }
    this.build(new AudioContext({ latencyHint: 'interactive' }));
    await this.setSink(sinkId);
    this.timer = setInterval(() => this.schedule(), 25);
    await this.ctx.resume();
  }

  async setSink(sinkId) {
    if (!this.ctx || sinkId === undefined || !this.ctx.setSinkId) return;
    try { await this.ctx.setSinkId(sinkId || ''); } catch (e) { console.warn('[振動] 出力先を変えられません', e); }
  }

  // 音の経路を組み立てる（動作確認では OfflineAudioContext を渡して波形を調べる）
  build(ctx) {
    this.ctx = ctx;
    this.sum = ctx.createGain();
    this.sum.gain.value = SC_PARAMS.drive;
    const shaper = ctx.createWaveShaper();
    const n = 4096, curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = Math.tanh(((i / (n - 1)) * 2 - 1) * 4);   // 入力 −4〜+4 を tanh
    shaper.curve = curve;
    this.pre = ctx.createGain();   // WaveShaper は入力 −1〜+1 を curve に対応させるので 1/4 に縮めてから通す
    this.pre.gain.value = 0.25;
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass'; lpf.frequency.value = SC_PARAMS.lpf; lpf.Q.value = Math.SQRT1_2;
    this.master = ctx.createGain();
    this.master.gain.value = SC_PARAMS.amp;
    this.sum.connect(this.pre).connect(shaper).connect(lpf).connect(this.master).connect(ctx.destination);
    this.env1 = envCurve(0.005, 0.20);
    this.env2 = envCurve(0.005, 0.10);
  }

  voice(t, freq, amp, env, dur) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = 0;
    g.gain.setValueCurveAtTime(env.map((v) => v * amp), t, dur);
    osc.connect(g).connect(this.sum);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  beat(t) {
    this.voice(t, SC_PARAMS.freq1, SC_PARAMS.amp1, this.env1, 0.205);
    this.voice(t + SC_PARAMS.delay, SC_PARAMS.freq2, SC_PARAMS.amp2, this.env2, 0.105);
    if (this.onBeat) {
      const ms = performance.now() + (t - this.ctx.currentTime) * 1000;
      const cb = this.onBeat;
      setTimeout(() => cb(ms), Math.max(0, ms - performance.now()));
    }
  }

  schedule() {
    if (!this.running) return;
    const now = this.ctx.currentTime;
    while (this.nextBeat < now + 0.12) {
      if (this.nextBeat < now - 0.05) this.nextBeat = now + 0.01;   // タブが裏に回って遅れたときは飛ばす
      this.beat(this.nextBeat);
      this.nextBeat += 1 / this.rate;
    }
  }

  // テンポを変える（拍/秒）。SC の Impulse と同じく、拍を途切れさせずに次の拍までの残りを伸び縮みさせる
  setRate(rate) {
    rate = Math.min(3.0, Math.max(0.5, rate));   // 30〜180 BPM
    if (this.running && this.ctx) {
      const now = this.ctx.currentTime;
      const remain = this.nextBeat - now;
      // まだ予約していない次の拍だけを動かす（予約済みの拍は 0.12 秒以内）
      if (remain > 0.12) this.nextBeat = now + remain * (this.rate / rate);
    }
    this.rate = rate;
  }

  start(rate) {
    if (rate) this.rate = Math.min(3.0, Math.max(0.5, rate));
    if (this.running) return;
    this.running = true;
    this.nextBeat = this.ctx.currentTime + 0.05;
    this.schedule();
  }

  stop() { this.running = false; }
}

// ------------------------------------------------------------------ 記録
export class CsvLog {
  constructor(prefix, header) {
    this.prefix = prefix;
    this.header = header;
    this.rows = [];
    this.started = new Date();
  }
  add(row) { this.rows.push(row); }
  download() {
    if (!this.rows.length) return;
    const pad = (n) => String(n).padStart(2, '0');
    const d = this.started;
    const name = `${this.prefix}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.csv`;
    const text = [this.header, ...this.rows].map((r) => r.join(',')).join('\n') + '\n';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    console.log('[記録] ダウンロード:', name);
  }
}

// URL の ?simulate&seconds=90 などを読む
export function params() {
  const q = new URLSearchParams(location.search);
  return {
    has: (k) => q.has(k) && q.get(k) !== '0' && q.get(k) !== 'false',
    num: (k, def) => (q.has(k) && q.get(k) !== '' && !isNaN(+q.get(k)) ? +q.get(k) : def),
    str: (k, def) => (q.has(k) ? q.get(k) : def),
  };
}
