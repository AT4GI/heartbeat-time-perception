/*
artwork_heartbeat.scd
---------------------
卒論作品「時間知覚の揺らぎ」用の偽心拍振動パッチ。
実験用の supercollider/woojer_heartbeat.scd と同じ振動波形（SynthDef）を使うが、
テンポを連続的に変えられるように、OSC の受け口を作品用に分けている。
（実験用パッチは論文の方法と対応させるため変更しない）

OSCメッセージ（Python: artwork/time_fluctuation.py から送る。ポート 57055）:
  /art/rate [Hz]   : 振動のテンポ（拍/秒）。鳴っていなければ開始し、鳴っていれば拍を途切れさせずにテンポだけ変える
  /art/stop [1]    : 振動停止

起動手順は artwork/README.md を参照。
*/

(
thisProcess.openUDPPort(57055);

Routine {
    if (s.serverRunning) {
        s.quit;
        while ({ s.serverRunning }, { 0.2.wait });
        0.5.wait;
    };

    s.options.outDevice = ServerOptions.outDevices.detect { |d|
        d.contains("WASAPI") and: { d.contains("スピーカー") } and: { d.contains("Woojer") }
    } ?? { "Woojer の WASAPI スピーカーが見つかりません".warn; nil };
    s.options.inDevice = "WASAPI : Surfaceステレオマイク";
    s.addr_(NetAddr("127.0.0.1", 57210));

    s.waitForBoot({
        // 実験用パッチと同じ心拍様の波形（1拍 = 65 Hz と 90 Hz の2つの低周波）
        SynthDef(\artHeartbeat, {
            arg out = 0, amp = 0.9, rate = 1.2,
                freq1 = 65, freq2 = 90,
                delay = 0.18, amp1 = 1.0, amp2 = 0.7,
                drive = 2.0, lpfFreq = 150;
            var trig, env1, env2, sig1, sig2, totalSig;
            trig = Impulse.ar(rate);
            env1 = EnvGen.ar(Env.perc(0.005, 0.20), trig);
            sig1 = SinOsc.ar(freq1) * env1 * amp1;
            env2 = EnvGen.ar(Env.perc(0.005, 0.10), DelayC.ar(trig, 0.5, delay));
            sig2 = SinOsc.ar(freq2) * env2 * amp2;
            totalSig = ((sig1 + sig2) * drive).tanh;
            totalSig = LPF.ar(totalSig, lpfFreq);
            Out.ar(out, totalSig.dup * amp);
        }).add;

        s.sync;
        ~artSynth = nil;

        OSCdef(\artRate, { |msg|
            try {
                var rate = (msg[1] ? 1.2).clip(0.5, 3.0);   // 30〜180 BPM の範囲に制限
                if (~artSynth.isNil) {
                    ~artSynth = Synth(\artHeartbeat, [\rate, rate, \amp, 0.9]);
                    ("作品: 振動開始 " ++ (rate * 60).round(0.1) ++ " BPM").postln;
                } {
                    ~artSynth.set(\rate, rate);
                };
            } { |e| ("ERROR /art/rate: " ++ e.errorString).postln };
        }, '/art/rate');

        OSCdef(\artStop, { |msg|
            try {
                if (~artSynth.notNil) { ~artSynth.free; ~artSynth = nil };
                "作品: 振動停止".postln;
            } { |e| ("ERROR /art/stop: " ++ e.errorString).postln };
        }, '/art/stop');

        "artwork_heartbeat.scd 読み込み完了".postln;
        ("Python用固定ポート : 57055").postln;
        ("出力デバイス       : " ++ s.options.outDevice).postln;
    });
}.play;
)

// 手動テスト（個別に選択して Ctrl+Enter）
// thisProcess.sendMsg("/art/rate", 1.2);
// thisProcess.sendMsg("/art/rate", 1.32);
// thisProcess.sendMsg("/art/stop", 1);
