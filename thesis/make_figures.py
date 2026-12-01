"""
make_figures.py
---------------
卒論の図（第3章・第4章）を作る。出力: thesis/figures/*.png

使い方（このリポジトリのルートで）:
    python analysis/analyze.py       # 先に本番分析を実行（analysis/output/trials.csv を作る）
    python thesis/make_figures.py

第4章の数値は analyze.py と同じ除外後の試行（trials.csv）から計算する。
心拍らしさの評定は analyze.py の build_dataset() で読み込む。
"""

import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, Rectangle
import numpy as np
import pandas as pd
from scipy import stats

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "analysis"))
import analyze  # noqa: E402

OUT = Path(__file__).resolve().parent / "figures"
OUT.mkdir(exist_ok=True)

plt.rcParams.update({
    "font.family": ["Yu Gothic", "Meiryo", "sans-serif"],
    "font.size": 10,
    "axes.edgecolor": "#666666",
    "axes.labelcolor": "#191919",
    "xtick.color": "#666666",
    "ytick.color": "#666666",
    "axes.spines.top": False,
    "axes.spines.right": False,
    "savefig.dpi": 300,
    "savefig.bbox": "tight",
})
INK, INK2, GRID = "#191919", "#666666", "#e5e5e5"

CONDS = ["true_heartbeat", "fast_false", "slow_false", "no_vibration"]
LABEL = {"true_heartbeat": "等倍", "fast_false": "速い偽心拍", "slow_false": "遅い偽心拍", "no_vibration": "振動なし"}
COLOR = {"true_heartbeat": "#257de0", "fast_false": "#f47230", "slow_false": "#00b894", "no_vibration": "#666666"}
MARKER = {"true_heartbeat": "o", "fast_false": "^", "slow_false": "v", "no_vibration": "s"}
LINESTYLE = {"true_heartbeat": "-", "fast_false": "-", "slow_false": "-", "no_vibration": "--"}


def box(ax, x, y, w, h, text, fc="#f3f7fd", ec="#257de0", fs=9.5, bold=False):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.02,rounding_size=0.08",
                                fc=fc, ec=ec, lw=1.2))
    ax.text(x + w / 2, y + h / 2, text, ha="center", va="center", fontsize=fs, color=INK,
            fontweight="bold" if bold else "normal", linespacing=1.4)


def arrow(ax, x1, y1, x2, y2, text=None, dy=0.12):
    ax.annotate("", xy=(x2, y2), xytext=(x1, y1),
                arrowprops=dict(arrowstyle="-|>", color=INK2, lw=1.2, shrinkA=0, shrinkB=0))
    if text:
        ax.text((x1 + x2) / 2, (y1 + y2) / 2 + dy, text, ha="center", va="bottom", fontsize=8, color=INK2)


# ---------------------------------------------------------------- 第2章
def fig2_1_pacemaker():
    """ペースメーカー・蓄積器モデルと、ペースメーカーが速まったときの予測"""
    fig, ax = plt.subplots(figsize=(7.4, 4.6))
    ax.set_xlim(0, 11.3); ax.set_ylim(0, 7.4); ax.axis("off")
    # 上段：仕組み
    ax.text(0.05, 7.15, "（a）仕組み", fontsize=9.5, color=INK, fontweight="bold")
    box(ax, 0.2, 5.3, 2.1, 1.3, "ペースメーカー\n一定の間隔で\nパルスを出す", fs=8.5)
    box(ax, 3.1, 5.3, 2.1, 1.3, "スイッチ\n判断する時間の\n間だけ通す", fs=8.5, fc="#ffffff", ec=INK2)
    box(ax, 6.0, 5.3, 2.1, 1.3, "蓄積器\n通ったパルスを\n数える", fs=8.5)
    box(ax, 8.9, 5.3, 2.1, 1.3, "判断\nパルスが多いほど\n長いと判断", fs=8, fc="#ffffff", ec=INK2)
    arrow(ax, 2.3, 5.95, 3.1, 5.95)
    arrow(ax, 5.2, 5.95, 6.0, 5.95)
    arrow(ax, 8.1, 5.95, 8.9, 5.95)
    # 下段：ペースメーカーの速さによる違い
    ax.text(0.05, 4.55, "（b）覚醒が高まり、ペースメーカーが速まったとき", fontsize=9.5, color=INK, fontweight="bold")
    x0, x1 = 3.0, 8.2
    for y, n, label, col in [(3.3, 8, "通常", "#257de0"), (1.6, 12, "ペースメーカーが速い", "#f47230")]:
        ax.text(2.8, y, label, ha="right", va="center", fontsize=9, color=INK)
        ax.plot([x0, x1], [y, y], color=INK2, lw=1)
        xs = np.linspace(x0 + 0.2, x1 - 0.2, n)
        ax.vlines(xs, y - 0.28, y + 0.28, color=col, lw=2.2)
        ax.text(8.5, y, f"パルス {n}個", va="center", fontsize=9, color=INK)
    ax.text(10.1, 3.3, "→ 4秒と感じる", va="center", fontsize=9, color=INK)
    ax.text(10.1, 1.6, "→ 4秒より\n　長く感じる", va="center", fontsize=9, color=INK)
    ax.annotate("", xy=(x0, 0.75), xytext=(x1, 0.75), arrowprops=dict(arrowstyle="<->", color=INK2, lw=1))
    ax.text((x0 + x1) / 2, 0.45, "実際の時間はどちらも同じ（例：4秒）", ha="center", va="top", fontsize=8.5, color=INK2)
    fig.savefig(OUT / "fig2_1_pacemaker.png"); plt.close(fig)


# ---------------------------------------------------------------- 第3章
def fig3_1_system():
    """実験システムの構成"""
    fig, ax = plt.subplots(figsize=(7.4, 3.2))
    ax.set_xlim(0, 11.2); ax.set_ylim(0, 4.4); ax.axis("off")
    box(ax, 0.05, 2.6, 1.9, 1.2, "心拍センサー\nCooSpo HW706\n（左前腕）", fs=9)
    box(ax, 3.35, 2.6, 2.1, 1.2, "実験プログラム\nPsychoPy\n（Python）", bold=True, fs=9)
    box(ax, 6.85, 2.6, 1.8, 1.2, "音声合成\nSuperCollider", fs=9)
    box(ax, 9.45, 2.6, 1.7, 1.2, "触覚デバイス\nWoojer\nStrap Edge", fs=9)
    box(ax, 3.35, 0.3, 2.1, 1.0, "画面・キーボード\n（時間再生課題）", fc="#f7f7f7", ec=INK2, fs=9)
    box(ax, 0.05, 0.3, 1.9, 1.0, "参加者", fc="#f7f7f7", ec=INK2, fs=9)
    arrow(ax, 1.95, 3.2, 3.35, 3.2, "平均心拍数\n（Bluetooth）")
    arrow(ax, 5.45, 3.2, 6.85, 3.2, "テンポ\n（OSC）")
    arrow(ax, 8.65, 3.2, 9.45, 3.2, "振動\n波形")
    ax.annotate("", xy=(4.4, 1.3), xytext=(4.4, 2.6),
                arrowprops=dict(arrowstyle="<|-|>", color=INK2, lw=1.2))
    ax.annotate("", xy=(1.95, 0.8), xytext=(3.35, 0.8),
                arrowprops=dict(arrowstyle="<|-|>", color=INK2, lw=1.2))
    ax.text(10.3, 2.4, "左胸に振動を提示\n（1拍＝65 Hz＋90 Hz）", ha="center", va="top", fontsize=8, color=INK2)
    ax.text(1.0, 2.4, "左前腕に装着", ha="center", va="top", fontsize=8, color=INK2)
    fig.savefig(OUT / "fig3_1_system.png"); plt.close(fig)


def fig3_2_trial():
    """1試行の流れ"""
    fig, ax = plt.subplots(figsize=(7.2, 2.4))
    ax.set_xlim(0, 10.4); ax.set_ylim(-0.2, 3.0); ax.axis("off")
    segs = [(0.2, 1.6, "固視点\n＋", "2秒"),
            (1.9, 3.0, "白い丸\n●", "目標時間\n（4・8・12秒）"),
            (5.0, 0.9, "空白", "0.5秒"),
            (6.0, 1.5, "再生の\n教示", "押すまで"),
            (7.6, 2.6, "スペースキーを\n押し続ける", "再生時間\n（押してから離すまで）")]
    for x, w, t, d in segs:
        box(ax, x, 1.3, w, 1.3, t, fc="#ffffff", ec=INK2)
        ax.text(x + w / 2, 1.05, d, ha="center", va="top", fontsize=8, color=INK2)
    for (x, w, *_), (x2, *__) in zip(segs[:-1], segs[1:]):
        arrow(ax, x + w, 1.95, x2, 1.95)
    ax.add_patch(Rectangle((0.2, -0.05), 10.0, 0.25, fc="#fde3d6", ec="none"))
    ax.text(5.2, 0.075, "振動条件では、偽心拍の振動がブロックの終わりまで続く", ha="center", va="center",
            fontsize=8, color=INK)
    fig.savefig(OUT / "fig3_2_trial.png"); plt.close(fig)


def fig3_3_procedure():
    """実験全体の流れ（短時間版）"""
    fig, ax = plt.subplots(figsize=(7.4, 3.0))
    ax.set_xlim(0, 10.5); ax.set_ylim(0, 3.6); ax.axis("off")
    items = [("説明\n同意\n装着", "#f7f7f7", INK2), ("スクリー\nニング", "#f7f7f7", INK2),
             ("練習\n3試行", "#f7f7f7", INK2),
             ("ブロ\nック\n1", "#f3f7fd", "#257de0"), ("ブロ\nック\n2", "#f3f7fd", "#257de0"),
             ("休憩\n60秒", "#f7f7f7", INK2),
             ("ブロ\nック\n3", "#f3f7fd", "#257de0"), ("ブロ\nック\n4", "#f3f7fd", "#257de0"),
             ("デブリー\nフィング", "#f7f7f7", INK2), ("SAQ\n事後\n説明", "#f7f7f7", INK2)]
    w, gap, x = 0.93, 0.12, 0.05
    xs = []
    for t, fc, ec in items:
        box(ax, x, 1.9, w, 1.2, t, fc=fc, ec=ec, fs=8)
        xs.append(x); x += w + gap
    for x1 in xs[:-1]:
        arrow(ax, x1 + w, 2.5, x1 + w + gap, 2.5)
    box(ax, 1.2, 0.15, 8.1, 1.0, "1ブロック＝1条件：慣れフェーズ（60秒、その条件の振動を提示）\n→ 本試行6試行（4・8・12秒 × 各2試行、順序はランダム）",
        fc="#ffffff", ec="#257de0", fs=8.5)
    ax.plot([xs[3], 1.2], [1.9, 1.15], color="#257de0", lw=0.8, ls=":")
    ax.plot([xs[3] + w, 9.3], [1.9, 1.15], color="#257de0", lw=0.8, ls=":")
    ax.text(5.25, 3.3, "4ブロックの条件の順序は、8通りの順序表から割り当てた", ha="center", fontsize=8, color=INK2)
    fig.savefig(OUT / "fig3_3_procedure.png"); plt.close(fig)


# ---------------------------------------------------------------- 第4章
def cell_means(trials):
    cell = trials.groupby(["pid", "condition", "target"])["rel_error"].mean().reset_index()
    return cell


def fig4_2_condition_duration(trials):
    """条件×提示時間の相対誤差（参加者平均±SE）"""
    cell = cell_means(trials)
    fig, ax = plt.subplots(figsize=(6.0, 3.8))
    offsets = {c: o for c, o in zip(CONDS, [-0.36, -0.12, 0.12, 0.36])}
    for c in CONDS:
        g = cell[cell.condition == c].groupby("target")["rel_error"]
        m, se = g.mean() * 100, g.sem() * 100
        x = m.index + offsets[c]
        ax.errorbar(x, m, yerr=se, color=COLOR[c], marker=MARKER[c], ms=7, lw=2, ls=LINESTYLE[c],
                    capsize=3, elinewidth=1.2, mec="white", mew=1, label=LABEL[c])
    ax.axhline(0, color=INK2, lw=0.8)
    ax.set_xticks([4, 8, 12]); ax.set_xticklabels(["4秒", "8秒", "12秒"])
    ax.set_xlabel("提示時間"); ax.set_ylabel("相対誤差（%）")
    ax.yaxis.grid(True, color=GRID, lw=0.8); ax.set_axisbelow(True)
    ax.legend(frameon=False, ncol=4, loc="upper center", bbox_to_anchor=(0.5, 1.12), fontsize=9)
    fig.savefig(OUT / "fig4_2_condition_duration.png"); plt.close(fig)


def fig4_3_contrasts(trials):
    """参加者ごとの条件差（相対誤差の差）"""
    cell = cell_means(trials)
    pm = cell.groupby(["pid", "condition"])["rel_error"].mean().unstack() * 100
    pm["heart3"] = pm[["true_heartbeat", "fast_false", "slow_false"]].mean(axis=1)
    pairs = [("速い −\n遅い", pm.fast_false - pm.slow_false),
             ("速い −\n等倍", pm.fast_false - pm.true_heartbeat),
             ("遅い −\n等倍", pm.slow_false - pm.true_heartbeat),
             ("心拍3条件 −\n振動なし", pm.heart3 - pm.no_vibration)]
    fig, ax = plt.subplots(figsize=(6.0, 3.8))
    rng = np.random.default_rng(1)
    for i, (name, d) in enumerate(pairs):
        d = d.dropna()
        ax.scatter(i + rng.uniform(-0.12, 0.12, len(d)), d, s=22, color="#84b9f3", edgecolor="white",
                   lw=0.6, zorder=2)
        m = d.mean(); ci = stats.t.ppf(0.975, len(d) - 1) * d.sem()
        ax.errorbar(i + 0.28, m, yerr=ci, color="#1b64be", marker="D", ms=7, capsize=4, lw=2, zorder=3)
        ax.text(i + 0.38, m, f"{m:+.1f}".replace("-", "−"), va="center", fontsize=8.5, color=INK)
    ax.axhline(0, color=INK2, lw=0.8)
    ax.set_xticks(range(len(pairs))); ax.set_xticklabels([p[0] for p in pairs])
    ax.set_xlim(-0.5, len(pairs) - 0.3)
    ax.set_ylabel("相対誤差の差（%ポイント）")
    ax.yaxis.grid(True, color=GRID, lw=0.8); ax.set_axisbelow(True)
    fig.savefig(OUT / "fig4_3_contrasts.png"); plt.close(fig)


def fig4_1_ratings(ratings):
    """心拍らしさの評定"""
    hb = ["true_heartbeat", "fast_false", "slow_false"]
    fig, ax = plt.subplots(figsize=(4.6, 3.4))
    rng = np.random.default_rng(2)
    for i, c in enumerate(hb):
        v = ratings[ratings.condition == c]["hb_rating"]
        counts = v.value_counts()
        for val, n in counts.items():
            xs = i - 0.15 + np.linspace(-0.08 * (n - 1) / 2, 0.08 * (n - 1) / 2, n) if n > 1 else [i - 0.15]
            ax.scatter(xs, [val] * n, s=18, color=COLOR[c], alpha=0.55, edgecolor="white", lw=0.5)
        ax.errorbar(i + 0.22, v.mean(), yerr=v.sem(), color=COLOR[c], marker=MARKER[c], ms=8,
                    capsize=4, lw=2, mec="white", mew=1)
        ax.text(i + 0.32, v.mean(), f"{v.mean():.2f}", va="center", fontsize=8.5, color=INK)
    ax.set_xticks(range(3)); ax.set_xticklabels([LABEL[c] for c in hb])
    ax.set_xlim(-0.55, 2.65)
    ax.set_yticks(range(1, 6)); ax.set_ylim(0.5, 5.5)
    ax.set_ylabel("心拍らしさの評定（1〜5）")
    ax.yaxis.grid(True, color=GRID, lw=0.8); ax.set_axisbelow(True)
    fig.savefig(OUT / "fig4_1_ratings.png"); plt.close(fig)


def main():
    fig2_1_pacemaker()
    fig3_1_system(); fig3_2_trial(); fig3_3_procedure()
    trials = pd.read_csv(analyze.OUTPUT_DIR / "trials.csv")
    participants, _, ratings = analyze.build_dataset(analyze.DEFAULT_DATA_DIR, False, 0)
    completed = participants[participants["completed"]]
    ratings = ratings[ratings["pid"].isin(completed["pid"]) & ratings["condition"].isin(CONDS[:3])]
    fig4_2_condition_duration(trials)
    fig4_3_contrasts(trials)
    fig4_1_ratings(ratings)
    print("saved:", *sorted(p.name for p in OUT.glob("*.png")))


if __name__ == "__main__":
    main()
