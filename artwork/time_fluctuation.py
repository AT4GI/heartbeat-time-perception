"""
time_fluctuation.py
-------------------
卒論作品「時間知覚の揺らぎ」（仮題）の本体。

体験者は胸に Woojer、左前腕に HW706 を着け、マウスカーソルを画面の上下に動かす。
カーソルを上にするほど偽心拍（振動）のテンポが実測心拍より速く（最大 +10%）、画面が緑になる。
下にするほど遅く（最大 −10%）、画面が赤くなる。テンポ・色・丸いカーソルはマウスを追って少しずつ変わる（既定 2.5%/秒）。
画面には時間だけを表示する。大きい数字が「あなたの時計」、小さい数字が実際の時間。
振動が速いほど、あなたの時計はゆっくり進む。考え方と根拠は artwork/README.md。

起動（リポジトリのルートで。SuperCollider で artwork/artwork_heartbeat.scd を先に起動しておく）:
    python artwork/time_fluctuation.py             # HW706 を使う
    python artwork/time_fluctuation.py --simulate  # HW706 なし（心拍は約72 BPMの模擬値）

操作:
    クリック / スペース : スタート（止まっているときは、0 に戻してからスタート）
    Esc                 : ストップ（振動を止め、時間を止める）
    R                   : 0 に戻す
    F11                 : 全画面の切り替え
    Q / ウィンドウを閉じる : 終了

主なオプション:
    --gain 0.5       テンポのずれを時計の進みに反映する強さ（0.5 = 本研究の実験結果に合わせた強さ）
    --ramp 2.5       テンポが変わる速さの上限（%/秒）。丸いカーソルもこの速さでマウスを追う
    --seconds 60     1回の体験の長さ（秒）。過ぎると自動で止まる
    --fullscreen     全画面で起動する
    --no-log         体験の記録（artwork/logs/）を残さない

画面に出さないデータ（実測心拍・振動のテンポ・ずれ・2つの時計の差の推移）は、
artwork/logs/art-日時.csv に記録する。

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

from PIL import Image, ImageDraw, ImageTk
from pythonosc import udp_client

SC_IP, SC_PORT = "127.0.0.1", 57055
HW706_NAME = "HW706"
HEART_RATE_UUID = "00002a37-0000-1000-8000-00805f9b34fb"
LOG_DIR = Path(__file__).resolve().parent / "logs"

MAX_OFFSET = 0.10          # テンポの操作範囲 ±10%（実験の速い・遅い偽心拍と同じ）
VALID_BPM = (40, 180)      # この範囲外の値（装着不良の0など）は無視して直前の値を使う
TICK_MS = 16
SPRING = 5.0               # 丸いカーソル（ずれ）がマウスを追うときのばね定数。大きいほどきびきび、小さいほどゆったり
EASE_SEC = 0.6             # 動き出し・止まり際に、最高速度まで加速（減速）するのにかける時間（秒）
CURSOR_X_LAG = 0.05        # 丸いカーソルの横の動きのなめらかさ（秒）

BASE = (18, 20, 23)        # ずれ 0 のときの背景
GREEN = (24, 128, 64)      # +10%（速い）のときの背景
RED = (150, 30, 30)        # −10%（遅い）のときの背景
INK = "#f5f5f5"
FONT_NUM = "Consolas"


# ---------------------------------------------------------------- 心拍の取得
class HeartRateSource:
    """HW706 から BPM を受け取る（別スレッドで BLE を動かす）。--simulate では模擬値を返す。
    接続状況は画面に出さず、コンソールに表示する。"""

    def __init__(self, simulate=False):
        self.simulate = simulate
        self.bpm = 72.0
        self._t0 = time.perf_counter()
        self._stop = threading.Event()
        self._status = None
        self.set_status("模擬心拍（HW706 なし）" if simulate else "HW706 を検索中…")
        if not simulate:
            threading.Thread(target=self._run, daemon=True).start()

    def set_status(self, text):
        if text != self._status:
            self._status = text
            print(f"[心拍] {text}", flush=True)

    def current(self):
        if self.simulate:  # 72 BPM 前後でゆっくり揺らぐ模擬値
            t = time.perf_counter() - self._t0
            return 72.0 + 2.0 * math.sin(t / 9.0) + 1.0 * math.sin(t / 3.7)
        return self.bpm

    def _on_notify(self, _sender, data: bytearray):
        bpm = struct.unpack_from("<H", data, 1)[0] if data[0] & 0x01 else data[1]
        if VALID_BPM[0] <= bpm <= VALID_BPM[1]:
            self.bpm = float(bpm)
            self.set_status("HW706 接続中")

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
            self.set_status("HW706 が見つかりません（72 BPM で続行）")
            return
        for attempt in range(3):
            try:
                async with BleakClient(device) as client:
                    await client.start_notify(HEART_RATE_UUID, self._on_notify)
                    self.set_status("HW706 接続中")
                    while not self._stop.is_set():
                        await asyncio.sleep(0.2)
                    await client.stop_notify(HEART_RATE_UUID)
                    return
            except Exception as e:  # Windows では接続直後に失敗することがあるので数回試す
                self.set_status(f"HW706 接続失敗（{attempt + 1}/3）: {e}")
                await asyncio.sleep(2.0)

    def close(self):
        self._stop.set()


# ---------------------------------------------------------------- 作品の状態
class Session:
    def __init__(self, gain, ramp_per_sec):
        self.gain = gain
        self.ramp = ramp_per_sec / 100.0
        self.target = 0.0          # カーソルの位置で決まる目標のずれ（−0.10〜+0.10）
        self.offset = 0.0          # 丸いカーソル・画面の色・振動に使うずれ（目標へ少しずつ近づく）
        self.vel = 0.0             # ずれの変化の速さ（/秒）
        self.reset()

    def reset(self):
        self.running = False
        self.real = 0.0            # 実際の経過時間（秒）
        self.felt = 0.0            # 「あなたの時計」（秒）
        self.history = []          # (実時間, あなたの時計−実時間, ずれ)。画面には出さず保持する

    def clock_rate(self):
        """偽心拍のテンポが (1+offset) 倍のとき、あなたの時計が進む速さ（実時間に対する倍率）。"""
        return 1.0 / (1.0 + self.gain * self.offset)

    def step(self, dt):
        # 止まっている間も、丸いカーソルと画面の色はカーソルを追う（振動と時計はスタート後だけ）
        # ばねのように、ゆっくり動き出してゆっくり止まる。速さは ramp（%/秒）を超えない
        d = min(dt, 0.05)
        acc = SPRING ** 2 * (self.target - self.offset) - 2 * SPRING * self.vel
        acc_max = self.ramp / EASE_SEC                      # 最高速度まで EASE_SEC 秒かけて加速・減速する
        acc = max(-acc_max, min(acc_max, acc))
        # 目標の手前で止まりきれる速さまでに抑える（行き過ぎない）
        v_lim = min(self.ramp, math.sqrt(2 * acc_max * abs(self.target - self.offset)))
        self.vel = max(-v_lim, min(v_lim, self.vel + acc * d))
        self.offset = max(-MAX_OFFSET, min(MAX_OFFSET, self.offset + self.vel * d))
        if self.running:
            self.real += dt
            self.felt += dt * self.clock_rate()
            if not self.history or self.real - self.history[-1][0] >= 0.2:
                self.history.append((self.real, self.felt - self.real, self.offset))


def background(offset):
    """ずれに応じた背景色。+側は緑、−側は赤へ、ずれの大きさに比例して近づける。"""
    k = min(1.0, abs(offset) / MAX_OFFSET)
    to = GREEN if offset > 0 else RED
    rgb = [round(b + (t - b) * k) for b, t in zip(BASE, to)]
    return "#%02x%02x%02x" % tuple(rgb)


# ---------------------------------------------------------------- 画面
class App:
    def __init__(self, root, args):
        self.root, self.args = root, args
        self.hr = HeartRateSource(args.simulate)
        self.osc = udp_client.SimpleUDPClient(SC_IP, SC_PORT)
        self.s = Session(args.gain, args.ramp)
        self.limit = args.seconds
        self.log_writer = self.log_file = None
        self.last_sent = None
        self.last_logged = -1.0
        self.mouse_x = None
        self.cur_x = None
        self.items = None          # 画面の部品（一度作って、位置と文字だけ更新する）
        self.size = None

        root.title("時間知覚の揺らぎ")
        root.geometry("1280x760")
        if args.fullscreen:
            root.attributes("-fullscreen", True)
        self.c = tk.Canvas(root, bg=background(0), highlightthickness=0, cursor="none")  # 矢印は隠し、丸いカーソルを描く
        self.c.pack(fill="both", expand=True)
        self.c.bind("<Motion>", self.move)
        self.c.bind("<Button-1>", lambda e: self.start())
        root.bind("<space>", lambda e: self.start())
        root.bind("<Escape>", lambda e: self.stop())
        root.bind("<Key-r>", lambda e: self.reset())
        root.bind("<Key-q>", lambda e: self.quit())
        root.bind("<F11>", lambda e: root.attributes("-fullscreen", not root.attributes("-fullscreen")))
        root.protocol("WM_DELETE_WINDOW", self.quit)
        self.prev = time.perf_counter()
        self.tick()

    # --- カーソルの高さ → 目標のずれ（上端 +10%、中央 0、下端 −10%）
    def move(self, e):
        h = max(1, self.c.winfo_height())
        self.mouse_x = e.x
        frac = min(1.0, max(0.0, (e.y - h * 0.1) / (h * 0.8)))   # 上下10%は端の値に張り付く
        self.s.target = MAX_OFFSET * (1 - 2 * frac)

    # --- 操作
    def start(self):
        if self.s.running:
            return
        if self.s.real > 0:
            self.s.reset()
        self.s.running = True
        self.last_sent = None
        self.open_log()

    def stop(self):
        if not self.s.running:
            return
        self.s.running = False
        self.osc.send_message("/art/stop", 1)
        self.close_log()

    def reset(self):
        self.stop()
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
        self.log_writer.writerow(["real_sec", "felt_sec", "target_offset", "offset", "clock_rate",
                                  "measured_bpm", "vibration_bpm", "gain"])

    def close_log(self):
        if self.log_file:
            self.log_file.close()
            print(f"[記録] 保存しました: {self.log_file.name}", flush=True)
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
                                          f"{self.s.offset:.4f}", f"{self.s.clock_rate():.4f}", f"{bpm:.1f}",
                                          f"{vib_bpm:.2f}", self.s.gain])
            if self.s.real >= self.limit:
                self.stop()
        self.draw(dt)
        self.root.after(TICK_MS, self.tick)

    def setup_items(self, w, h):
        """画面の部品を作る（大きさが変わったときだけ作り直す）。丸は縁をなめらかにした画像で描く。"""
        c = self.c
        c.delete("all")
        r = max(8, int(h * 0.018))
        big = 4 * (2 * r + 2)                     # 4倍の大きさで描いて縮小し、縁をなめらかにする
        img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        ImageDraw.Draw(img).ellipse((4, 4, big - 4, big - 4), fill=(245, 245, 245, 255))
        self.dot = ImageTk.PhotoImage(img.resize((2 * r + 2, 2 * r + 2), Image.LANCZOS))
        self.items = {
            "felt": c.create_text(w / 2, h * 0.46, text="", fill=INK, font=(FONT_NUM, -int(h * 0.22))),
            "real": c.create_text(w / 2, h * 0.66, text="", fill=INK, font=(FONT_NUM, -int(h * 0.06))),
            "dot": c.create_image(-100, -100, image=self.dot, state="hidden"),
        }
        self.size = (w, h)

    def draw(self, dt):
        c, s = self.c, self.s
        w, h = c.winfo_width(), c.winfo_height()
        if w < 10:
            return
        if self.size != (w, h):
            self.setup_items(w, h)
        c.configure(bg=background(s.offset))
        # 大きい数字：あなたの時計　小さい数字：実際の時間
        c.itemconfigure(self.items["felt"], text=f"{s.felt:.3f}")
        c.itemconfigure(self.items["real"], text=f"{s.real:.3f}")
        # 丸いカーソル：横はマウスを少しだけ遅れて、縦は今のずれの位置（ばねの動き）で追う
        if self.mouse_x is not None:
            if self.cur_x is None:
                self.cur_x = self.mouse_x
            self.cur_x += (self.mouse_x - self.cur_x) * (1 - math.exp(-dt / CURSOR_X_LAG))
            y = h * 0.1 + h * 0.8 * (1 - s.offset / MAX_OFFSET) / 2
            c.coords(self.items["dot"], self.cur_x, y)
            c.itemconfigure(self.items["dot"], state="normal")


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
    ap.add_argument("--gain", type=float, default=0.5, help="テンポのずれを時計に反映する強さ（既定 0.5）")
    ap.add_argument("--ramp", type=float, default=2.5, help="テンポが変わる速さの上限 %%/秒（既定 2.5）")
    ap.add_argument("--seconds", type=float, default=60.0, help="1回の体験の長さ（秒、既定 60）")
    ap.add_argument("--fullscreen", action="store_true", help="全画面で起動する")
    ap.add_argument("--no-log", action="store_true", help="体験の記録を残さない")
    args = ap.parse_args()
    enable_dpi_awareness()
    root = tk.Tk()
    App(root, args)
    root.mainloop()


if __name__ == "__main__":
    main()
