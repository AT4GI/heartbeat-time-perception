"""
time_fluctuation.py
-------------------
卒論作品「時間知覚の揺らぎ」（仮題）の本体。

体験者は胸に Woojer を着け、左のスライダーをマウスで上下にドラッグする。
上げると偽心拍（振動）のテンポが実測心拍の最大 +10% まで、下げると最大 −10% まで、
少しずつ変わる（既定は1秒あたり1%まで。急に変わらないようにするため）。
スタートを押すと「あなたの時計」がカウントアップを始める。偽心拍が速いほど、
あなたの時計はゆっくり進む（体内の時計が速まると、外の時間がゆっくり流れて感じられる、という表現）。
考え方と根拠は artwork/README.md。

起動（リポジトリのルートで。SuperCollider で artwork/artwork_heartbeat.scd を先に起動しておく）:
    python artwork/time_fluctuation.py             # HW706 を使う
    python artwork/time_fluctuation.py --simulate  # HW706 なし（心拍は約72 BPMの模擬値）

主なオプション:
    --gain 1.0       心拍テンポの変化を時計の進みに反映する強さ（1.0 = +10%で時計が約9%遅れる）
    --ramp 1.0       テンポが変わる速さの上限（%/秒）
    --minutes 5      1回の体験の上限時間（分）。過ぎると振動を止める
    --no-log         体験の記録（artwork/logs/）を残さない

キー操作: スペース = スタート/ストップ、R = リセット、F11 = 全画面、Esc = 終了

依存: bleak, python-osc（実験と同じ）。画面は標準の tkinter。
"""

import argparse
import asyncio
import csv
import math
import struct
import threading
import time
import tkinter as tk
from datetime import datetime
from pathlib import Path

from pythonosc import udp_client

SC_IP, SC_PORT = "127.0.0.1", 57055
HW706_NAME = "HW706"
HEART_RATE_UUID = "00002a37-0000-1000-8000-00805f9b34fb"
LOG_DIR = Path(__file__).resolve().parent / "logs"

MAX_OFFSET = 0.10          # テンポの操作範囲 ±10%（実験の速い・遅い偽心拍と同じ）
VALID_BPM = (40, 180)      # この範囲外の値（装着不良の0など）は無視して直前の値を使う
TICK_MS = 33

BG, INK, INK2, GRID = "#111418", "#f2f2f2", "#9aa3ad", "#2a3038"
FAST, SLOW, NEUTRAL = "#f47230", "#338ced", "#c8c8c8"
FONT = "Yu Gothic UI"


# ---------------------------------------------------------------- 心拍の取得
class HeartRateSource:
    """HW706 から BPM を受け取る（別スレッドで BLE を動かす）。--simulate では模擬値を返す。"""

    def __init__(self, simulate=False):
        self.simulate = simulate
        self.bpm = 72.0
        self.status = "模擬心拍（HW706 なし）" if simulate else "HW706 を検索中…"
        self._t0 = time.perf_counter()
        self._stop = threading.Event()
        if not simulate:
            threading.Thread(target=self._run, daemon=True).start()

    def current(self):
        if self.simulate:  # 72 BPM 前後でゆっくり揺らぐ模擬値
            t = time.perf_counter() - self._t0
            return 72.0 + 2.0 * math.sin(t / 9.0) + 1.0 * math.sin(t / 3.7)
        return self.bpm

    def _on_notify(self, _sender, data: bytearray):
        bpm = struct.unpack_from("<H", data, 1)[0] if data[0] & 0x01 else data[1]
        if VALID_BPM[0] <= bpm <= VALID_BPM[1]:
            self.bpm = float(bpm)
            self.status = "HW706 接続中"

    def _run(self):
        asyncio.run(self._ble())

    async def _ble(self):
        from bleak import BleakClient, BleakScanner
        device = None
        for d in await BleakScanner.discover(timeout=10.0):
            if d.name and HW706_NAME in d.name:
                device = d
                break
        if device is None:
            self.status = "HW706 が見つかりません（72 BPM で続行）"
            return
        for attempt in range(3):
            try:
                async with BleakClient(device) as client:
                    await client.start_notify(HEART_RATE_UUID, self._on_notify)
                    self.status = "HW706 接続中"
                    while not self._stop.is_set():
                        await asyncio.sleep(0.2)
                    await client.stop_notify(HEART_RATE_UUID)
                    return
            except Exception as e:  # Windows では接続直後に失敗することがあるので数回試す
                self.status = f"HW706 接続失敗（{attempt + 1}/3）: {e}"
                await asyncio.sleep(2.0)

    def close(self):
        self._stop.set()


# ---------------------------------------------------------------- 作品の状態
class Session:
    def __init__(self, gain, ramp_per_sec):
        self.gain = gain
        self.ramp = ramp_per_sec / 100.0
        self.reset()

    def reset(self):
        self.running = False
        self.target = 0.0          # スライダーで決めた目標のずれ（−0.10〜+0.10）
        self.offset = 0.0          # 実際に振動に使っているずれ（目標へ少しずつ近づく）
        self.real = 0.0            # 実際の経過時間（秒）
        self.felt = 0.0            # 「あなたの時計」（秒）
        self.history = []          # (実時間, あなたの時計−実時間, ずれ)

    def clock_rate(self):
        """偽心拍のテンポが (1+offset) 倍のとき、あなたの時計が進む速さ（実時間に対する倍率）。"""
        return 1.0 / (1.0 + self.gain * self.offset)

    def step(self, dt):
        step = self.ramp * dt
        self.offset += max(-step, min(step, self.target - self.offset))
        if self.running:
            self.real += dt
            self.felt += dt * self.clock_rate()
            if not self.history or self.real - self.history[-1][0] >= 0.2:
                self.history.append((self.real, self.felt - self.real, self.offset))


def fmt(sec):
    sec = max(sec, 0.0)
    return f"{int(sec // 60):02d}:{sec % 60:04.1f}"


# ---------------------------------------------------------------- 画面
class App:
    def __init__(self, root, args):
        self.root, self.args = root, args
        self.hr = HeartRateSource(args.simulate)
        self.osc = udp_client.SimpleUDPClient(SC_IP, SC_PORT)
        self.s = Session(args.gain, args.ramp)
        self.limit = args.minutes * 60
        self.log_writer = self.log_file = None
        self.last_sent = None
        self.last_logged = -1.0
        self.beat_phase = 0.0
        self.pulse = 0.0
        self.message = ""

        root.title("時間知覚の揺らぎ")
        root.configure(bg=BG)
        root.geometry("1280x760")
        self.c = tk.Canvas(root, bg=BG, highlightthickness=0)
        self.c.pack(fill="both", expand=True)
        self.btn = tk.Button(root, text="スタート", font=(FONT, 16, "bold"), width=10,
                             command=self.toggle, bg="#2d6a4f", fg="white", relief="flat")
        self.reset_btn = tk.Button(root, text="リセット", font=(FONT, 12), width=8,
                                   command=self.reset, bg="#3a414a", fg="white", relief="flat")
        self.c.bind("<Button-1>", self.drag)
        self.c.bind("<B1-Motion>", self.drag)
        root.bind("<space>", lambda e: self.toggle())
        root.bind("<Key-r>", lambda e: self.reset())
        root.bind("<F11>", lambda e: root.attributes("-fullscreen", not root.attributes("-fullscreen")))
        root.bind("<Escape>", lambda e: self.quit())
        root.protocol("WM_DELETE_WINDOW", self.quit)
        self.prev = time.perf_counter()
        self.tick()

    # --- スライダーの位置
    def slider_geom(self):
        w, h = self.c.winfo_width(), self.c.winfo_height()
        return w * 0.05, w * 0.09, h * 0.14, h * 0.78   # x0, x1, y_top, y_bottom

    def drag(self, e):
        x0, x1, yt, yb = self.slider_geom()
        if x0 - 50 <= e.x <= x1 + 50 and yt - 40 <= e.y <= yb + 40:
            frac = (e.y - yt) / (yb - yt)             # 上=0, 下=1
            self.s.target = max(-MAX_OFFSET, min(MAX_OFFSET, MAX_OFFSET * (1 - 2 * frac)))

    # --- 操作
    def toggle(self):
        if self.s.running:
            self.stop("ストップ")
        else:
            if self.s.real >= self.limit:
                self.reset()
            self.s.running = True
            self.last_sent = None
            self.btn.config(text="ストップ", bg="#9d0208")
            self.message = ""
            self.open_log()

    def stop(self, reason):
        self.s.running = False
        self.osc.send_message("/art/stop", 1)
        self.btn.config(text="スタート", bg="#2d6a4f")
        self.close_log()
        self.message = reason

    def reset(self):
        if self.s.running:
            self.stop("リセット")
        self.s.reset()

    def quit(self):
        try:
            self.osc.send_message("/art/stop", 1)
        finally:
            self.close_log()
            self.hr.close()
            self.root.destroy()

    # --- 記録（名前は記録しない）
    def open_log(self):
        if self.args.no_log:
            return
        LOG_DIR.mkdir(exist_ok=True)
        path = LOG_DIR / f"art-{datetime.now():%Y%m%d_%H%M%S}{'_simulate' if self.args.simulate else ''}.csv"
        self.log_file = open(path, "w", newline="", encoding="utf-8")
        self.log_writer = csv.writer(self.log_file)
        self.last_logged = -1.0
        self.log_writer.writerow(["real_sec", "felt_sec", "target_offset", "offset", "measured_bpm", "vibration_bpm"])

    def close_log(self):
        if self.log_file:
            self.log_file.close()
        self.log_file = self.log_writer = None

    # --- 毎フレームの処理
    def tick(self):
        now = time.perf_counter()
        dt, self.prev = now - self.prev, now
        self.s.step(dt)
        bpm = self.hr.current()
        vib_bpm = bpm * (1 + self.s.offset)
        if self.s.running:
            rate = vib_bpm / 60.0
            if self.last_sent is None or abs(rate - self.last_sent[0]) > 0.005 or now - self.last_sent[1] > 1.0:
                self.osc.send_message("/art/rate", float(rate))
                self.last_sent = (rate, now)
            if self.log_writer and self.s.real - self.last_logged >= 0.1:
                self.last_logged = self.s.real
                self.log_writer.writerow([f"{self.s.real:.3f}", f"{self.s.felt:.3f}", f"{self.s.target:.4f}",
                                          f"{self.s.offset:.4f}", f"{bpm:.1f}", f"{vib_bpm:.2f}"])
            self.beat_phase += dt * rate
            if self.beat_phase >= 1.0:
                self.beat_phase -= 1.0
                self.pulse = 1.0
            if self.s.real >= self.limit:
                self.stop(f"{self.args.minutes}分たったので終了しました")
        self.pulse = max(0.0, self.pulse - dt * 4)
        self.draw(bpm, vib_bpm)
        self.root.after(TICK_MS, self.tick)

    def color_for(self, off):
        return FAST if off > 0.002 else SLOW if off < -0.002 else NEUTRAL

    def draw(self, bpm, vib_bpm):
        c, s = self.c, self.s
        c.delete("all")
        w, h = c.winfo_width(), c.winfo_height()
        if w < 10:
            return
        f = lambda frac, *style: (FONT, -max(9, int(h * frac)), *style)   # 画面の高さに比例した文字サイズ（ピクセル）

        # 左：スライダー
        x0, x1, yt, yb = self.slider_geom()
        xm = (x0 + x1) / 2
        c.create_rectangle(xm - 5, yt, xm + 5, yb, fill=GRID, outline="")
        ymid = (yt + yb) / 2
        c.create_line(x0 - 8, ymid, x1 + 8, ymid, fill=INK2, dash=(3, 3))
        for y, t in [(yt, "+10%  速い"), (ymid, "0%  等倍"), (yb, "−10%  遅い")]:
            c.create_text(x1 + w * 0.012, y, text=t, fill=INK2, anchor="w", font=f(0.022))
        to_y = lambda off: ymid - (yb - yt) / 2 * off / MAX_OFFSET
        ty, ay = to_y(s.target), to_y(s.offset)
        rr = h * 0.022
        c.create_rectangle(x0, ty - 4, x1, ty + 4, outline=INK, width=2)                                # 目標
        c.create_oval(xm - rr, ay - rr, xm + rr, ay + rr, fill=self.color_for(s.offset), outline="")   # 実際
        c.create_text(xm, yb + h * 0.07, text="ドラッグして\nテンポを変える", fill=INK2, font=f(0.02),
                      justify="center")

        # 中央：時計
        cx = w * 0.50
        c.create_text(cx, h * 0.12, text="あなたの時計", fill=INK2, font=f(0.035))
        c.create_text(cx, h * 0.27, text=fmt(s.felt), fill=INK, font=("Consolas", -int(h * 0.17), "bold"))
        c.create_text(cx, h * 0.41, text=f"実際の時間  {fmt(s.real)}      差  {s.felt - s.real:+.1f} 秒",
                      fill=INK2, font=f(0.03))
        self.btn.config(font=f(0.03, "bold"))
        self.reset_btn.config(font=f(0.022))
        c.create_window(cx - w * 0.06, h * 0.50, window=self.btn)
        c.create_window(cx + w * 0.07, h * 0.50, window=self.reset_btn)
        note = self.message or ("振動はスタートを押すと始まります" if not s.running and s.real == 0 else "")
        if note:
            c.create_text(cx, h * 0.565, text=note, fill=INK2, font=f(0.02))

        # 右：振動のテンポで脈打つ円と数値
        px, py = w * 0.84, h * 0.22
        r = h * (0.06 + 0.03 * self.pulse)
        c.create_oval(px - r, py - r, px + r, py + r, fill=self.color_for(s.offset), outline="")
        c.create_text(px, py + h * 0.14, text=f"実測の心拍  {bpm:.0f} BPM", fill=INK2, font=f(0.022))
        c.create_text(px, py + h * 0.185, text=f"振動  {vib_bpm:.1f} BPM（{s.offset * 100:+.1f}%）",
                      fill=INK, font=f(0.026, "bold"))
        c.create_text(px, py + h * 0.23, text=f"時計の進み  {s.clock_rate():.3f} 倍", fill=INK2, font=f(0.022))

        # 下：あなたの時計と実際の時間の差の推移
        gx0, gx1, gy0, gy1 = w * 0.25, w - w * 0.04, h * 0.63, h - h * 0.09
        c.create_rectangle(gx0, gy0, gx1, gy1, outline=GRID)
        gmid = (gy0 + gy1) / 2
        c.create_line(gx0, gmid, gx1, gmid, fill=GRID)
        span = max(60.0, s.real)
        dmax = max(2.0, max((abs(d) for _, d, _ in s.history), default=0) * 1.2)
        for y, t in [(gy0, f"+{dmax:.0f}秒"), (gmid, "0"), (gy1, f"−{dmax:.0f}秒")]:
            c.create_text(gx0 - 8, y, text=t, fill=INK2, anchor="e", font=f(0.018))
        c.create_text(gx0, gy1 + h * 0.035, text="あなたの時計と実際の時間の差（下にいくほど、あなたの時計が遅れている）",
                      fill=INK2, anchor="w", font=f(0.02))
        pts = [(gx0 + (gx1 - gx0) * t / span, gmid - (gy1 - gy0) / 2 * d / dmax, off) for t, d, off in s.history]
        for (xa, ya, oa), (xb, yb2, _) in zip(pts, pts[1:]):
            c.create_line(xa, ya, xb, yb2, fill=self.color_for(oa), width=3)

        c.create_text(w * 0.015, h * 0.02, text=self.hr.status, fill=INK2, anchor="nw", font=f(0.02))


def enable_dpi_awareness():
    """Windows の表示スケール（125%・150%など）で画面がぼやけたり、はみ出したりしないようにする。"""
    try:
        import ctypes
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        pass


def main():
    ap = argparse.ArgumentParser(description="卒論作品「時間知覚の揺らぎ」")
    ap.add_argument("--simulate", action="store_true", help="HW706 なし（模擬心拍）")
    ap.add_argument("--gain", type=float, default=1.0, help="テンポの変化を時計に反映する強さ（既定 1.0）")
    ap.add_argument("--ramp", type=float, default=1.0, help="テンポが変わる速さの上限 %%/秒（既定 1.0）")
    ap.add_argument("--minutes", type=float, default=5.0, help="1回の体験の上限（分、既定 5）")
    ap.add_argument("--no-log", action="store_true", help="体験の記録を残さない")
    args = ap.parse_args()
    enable_dpi_awareness()
    root = tk.Tk()
    App(root, args)
    root.mainloop()


if __name__ == "__main__":
    main()
