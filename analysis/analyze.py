"""
analyze.py
----------
卒論 第4章（結果）の分析パイプライン。論文草稿 3.8節「分析計画」を実装する。

使い方（このリポジトリのルートで）:
    python analysis/analyze.py --blind      # 条件ラベルを参加者ごとにシャッフルして実行（動作確認用）
    python analysis/analyze.py              # 本番。完了者が TARGET_N 名に達していないと止まる

出力: analysis/output/（.gitignore対象。参加者名は出力せず、S01/P01形式のIDのみ使う）
    report.md            結果のまとめ（表・検定結果）
    participants.csv     参加者ごとの属性（版・BLE修正前後・SAQ得点など）
    trials.csv           分析に使った試行データ
    fig_condition_duration.png   条件×時間長の相対誤差

途中で検定しない方針（最終N=20を2026-10-06に固定、2026-12-01に17名で打ち切り）のため、完了者がTARGET_N名未満のときは
--blind でしか実行できない。--blind では各参加者の4条件のラベルをランダムに入れ替える
（試行データと心拍らしさ評定に同じ入れ替えを適用）ので、本当の条件差は分からない。

依存: pandas, numpy, scipy, statsmodels, matplotlib
"""

import argparse
import re
import sys
import warnings
from datetime import datetime
from itertools import combinations
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA_DIR = ROOT / "heart_time_experiment" / "data"
OUTPUT_DIR = Path(__file__).resolve().parent / "output"

TARGET_N = 17  # 最終サンプルサイズ（完了者数）。2026-10-06に20名で固定したが、提出期限（2026-12-15）のため指導教員の了承を得て2026-12-01に17名で打ち切り
CONDITIONS = ["true_heartbeat", "fast_false", "slow_false", "no_vibration"]
HEARTBEAT_CONDITIONS = ["true_heartbeat", "fast_false", "slow_false"]
DURATIONS = [4.0, 8.0, 12.0]
TRIALS_PER_CELL = {"short": 2, "precision": 3}

# 実施期間中のプログラム変更（論文草稿 3.2節）
BLE_FIX_AT = datetime(2026, 7, 28, 12, 19)    # HW706 BLE接続の安定化（3630bf3）
INITIAL_COHORT_BEFORE = datetime(2026, 10, 6)  # これより前の参加者＝初期参加者（予備実験と同一手順）

# SAQ: 原著で除外推奨の7項目を除く28項目の合計を用いる（saq.pyと同じ定義）
SAQ_EXCLUDED_ITEMS = {1, 2, 5, 8, 20, 22, 29}
# 2因子の項目構成（Longarzo et al., 2015, Results・Table 2）。
# 項目30は両因子にほぼ同じ負荷（F1 .32 / F2 .31）を持ち、原著本文でも両方の因子に含めて記載されているため、両方の下位尺度に入れる
SAQ_FACTORS = {
    "saq_visceral": [3, 6, 7, 12, 13, 17, 19, 21, 23, 26, 27, 30, 32, 33, 35],   # F1：内臓感覚（15項目、0〜60）
    "saq_somatic":  [4, 9, 10, 11, 14, 15, 16, 18, 24, 25, 28, 30, 31, 34],      # F2：体性感覚（14項目、0〜56）
}

# 試行の除外（2026-11-10決定、論文草稿3.8節）：再生時間がこれ未満の試行はキーの押し間違いとみなして全分析から除外する
MIN_REPRODUCED_SEC = 0.5
EXTREME_RATIO = (0.25, 3.0)  # 再生/提示がこの範囲外の試行を除外（2026-11-11決定）

# 打楽器経験（2026-11-10決定、案A）：ドラム・パーカッション類の経験があれば期間を問わず「あり」。
# スクリーニングC2の楽器名は自由記述なので、表記ゆれ（dram など）も拾う
PERCUSSION_RE = re.compile(r"dru?m|dram|percussion|ドラム|パーカッション|打楽器|太鼓|カホン|cajon", re.IGNORECASE)

# 楽器経験年数（screening.pyのINSTRUMENT_YEARS_CHOICES）→ 順序尺度（0=経験なし）
MUSIC_YEARS_LEVELS = {
    "6ヶ月未満": 1, "6ヶ月以上1年未満": 2, "1年以上2年未満": 3,
    "2年以上5年未満": 4, "5年以上10年未満": 5, "10年以上": 6,
}

CONDITION_STYLE = {  # 色は dataviz の既定カテゴリ順。白黒印刷でも区別できるようマーカーと線種も変える
    "true_heartbeat": ("#2a78d6", "o", "-", "true（×1.0）"),
    "fast_false":     ("#eb6834", "^", "--", "fast（×1.1）"),
    "slow_false":     ("#1baf7a", "v", "-.", "slow（×0.9）"),
    "no_vibration":   ("#eda100", "s", ":", "振動なし"),
}

KEY_RE = re.compile(r"^(?P<name>.+)_(?P<dt>\d{8}_\d{6})(?P<suffix>_precision|_posthoc)?$")


# ===== 読み込み =====
def parse_key(key):
    """'名前_YYYYMMDD_HHMMSS[_precision]' を (名前, 日時, サフィックス) に分ける。"""
    m = KEY_RE.match(key)
    if not m:
        return None
    return m["name"], datetime.strptime(m["dt"], "%Y%m%d_%H%M%S"), m["suffix"] or ""


def normalize_name(name):
    return re.sub(r"\s+", "", name).lower()


def load_participants(data_dir):
    """data/直下の sub-NN_*.csv を参加者として読み込む（excluded/ などのサブフォルダは見ない）。"""
    participants, trials = [], []
    for path in sorted(data_dir.glob("sub-*.csv")):
        m = re.match(r"sub-(\d+)_(.+)\.csv$", path.name)
        if not m:
            continue
        number, key = int(m[1]), m[2]
        parsed = parse_key(key)
        if parsed is None:
            print(f"[skip] ファイル名を解釈できません: sub-{m[1]}_…", file=sys.stderr)
            continue
        name, session_dt, suffix = parsed
        protocol = "precision" if suffix == "_precision" else "short"
        pid = f"{'P' if protocol == 'precision' else 'S'}{number:02d}"

        df = pd.read_csv(path, encoding="utf-8")
        df = df[df["is_practice"].astype(str) != "True"]
        n_blocks = df["block_number"].nunique()
        expected = len(CONDITIONS) * len(DURATIONS) * TRIALS_PER_CELL[protocol]
        participants.append({
            "pid": pid, "key": key, "name_norm": normalize_name(name),
            "protocol": protocol, "session": session_dt,
            "completed": n_blocks == len(CONDITIONS) and len(df) == expected,
            "n_trials": len(df),
            "ble": "post" if session_dt >= BLE_FIX_AT else "pre",
            "initial_cohort": session_dt < INITIAL_COHORT_BEFORE,
            "condition_order": ">".join(df.drop_duplicates("block_number").sort_values("block_number")["condition"]),
        })
        trials.append(pd.DataFrame({
            "pid": pid, "condition": df["condition"], "target": df["target_duration"].astype(float),
            "reproduced": df["reproduced_duration"].astype(float),
            "rel_error": df["relative_error"].astype(float),
            "block": df["block_number"].astype(int), "trial": df["trial_number"].astype(int),
        }))
    return pd.DataFrame(participants), pd.concat(trials, ignore_index=True)


def load_screening(data_dir, key):
    """screening-<key>.csv から音楽経験（楽器経験の有無・打楽器経験の有無・最長の経験年数）を取り出す。"""
    path = data_dir / f"screening-{key}.csv"
    out = {"music_any": np.nan, "percussion_any": np.nan, "music_level": np.nan, "music_ongoing": np.nan}
    if not path.exists():
        return out
    df = pd.read_csv(path, encoding="utf-8").set_index("item_id")
    if "C2" not in df.index:
        return out
    if not str(df.loc["C2", "response"]).startswith("はい"):
        return {"music_any": False, "percussion_any": False, "music_level": 0, "music_ongoing": False}
    info = str(df.loc["C2", "additional_info"])
    levels = [lv for label, lv in MUSIC_YEARS_LEVELS.items() if label in info]
    # 楽器名は「楽器名 (年数, 継続/終了); 楽器名 (…)」の形。括弧の外の楽器名だけで打楽器かを判定する
    instruments = [part.split("(")[0].strip() for part in info.split(";")]
    # 複数楽器の場合は最も長い経験年数を採用する
    return {"music_any": True, "percussion_any": any(PERCUSSION_RE.search(i) for i in instruments),
            "music_level": max(levels) if levels else np.nan, "music_ongoing": "継続中" in info}


def load_debrief(data_dir, key):
    """debrief-<key>.csv から 秒数を数えたか（Q1）と、条件別の心拍らしさ評定を取り出す。
    no_vibrationの評定は、7/28以前の実装バグで誤って尋ねていた分も含めて常に使わない。"""
    path = data_dir / f"debrief-{key}.csv"
    if not path.exists():
        return {"counted": np.nan}, {}
    df = pd.read_csv(path, encoding="utf-8").set_index("item_id")
    counted = str(df.loc["Q1", "response"]).startswith("はい") if "Q1" in df.index else np.nan
    ratings = {}
    for item_id, row in df.iterrows():
        if str(item_id).startswith("HB") and row["condition_name"] in HEARTBEAT_CONDITIONS:
            m = re.match(r"(\d)", str(row["response"]))
            if m:
                ratings[row["condition_name"]] = int(m[1])
    return {"counted": counted}, ratings


def load_saq(data_dir, key, name_norm):
    """saq-<key>.csv（実験と同時）を優先し、なければ名前が一致する saq-*_posthoc.csv（事後回答）を使う。"""
    candidates = [data_dir / f"saq-{key}.csv"]
    for path in data_dir.glob("saq-*_posthoc.csv"):
        parsed = parse_key(path.stem[len("saq-"):])
        if parsed and normalize_name(parsed[0]) == name_norm:
            candidates.append(path)
    for path in candidates:
        if path.exists():
            df = pd.read_csv(path, encoding="utf-8")
            items = df[df["item_id"].str.match(r"SAQ\d{2}$")].copy()
            items["no"] = items["item_id"].str[3:].astype(int)
            score = dict(zip(items["no"], items["response"].astype(int)))
            out = {"saq_total28": sum(v for k, v in score.items() if k not in SAQ_EXCLUDED_ITEMS)}
            for factor, nos in SAQ_FACTORS.items():
                out[factor] = sum(score[n] for n in nos)
            out["saq_source"] = "posthoc" if path.stem.endswith("_posthoc") else "session"
            return out
    return {"saq_total28": np.nan, **{f: np.nan for f in SAQ_FACTORS}, "saq_source": "missing"}


def build_dataset(data_dir, blind, seed):
    participants, trials = load_participants(data_dir)
    if participants.empty:
        sys.exit(f"参加者データが見つかりません: {data_dir}")

    rng = np.random.default_rng(seed)
    extra, ratings_rows = [], []
    for p in participants.itertuples():
        scr = load_screening(data_dir, p.key)
        deb, ratings = load_debrief(data_dir, p.key)
        saq = load_saq(data_dir, p.key, p.name_norm)
        extra.append({**scr, **deb, **saq})
        if blind:
            # 参加者ごとに4条件のラベルをランダムに入れ替える（試行と評定に同じ入れ替えを適用）
            mapping = dict(zip(CONDITIONS, rng.permutation(CONDITIONS)))
            trials.loc[trials["pid"] == p.pid, "condition"] = trials.loc[trials["pid"] == p.pid, "condition"].map(mapping)
            ratings = {mapping[c]: v for c, v in ratings.items()}
        for cond, value in ratings.items():
            ratings_rows.append({"pid": p.pid, "condition": cond, "hb_rating": value})

    participants = pd.concat([participants, pd.DataFrame(extra)], axis=1).drop(columns=["name_norm"])
    ratings = pd.DataFrame(ratings_rows, columns=["pid", "condition", "hb_rating"])
    return participants, trials, ratings


# ===== 分析 =====
def cond_term(c):
    return f"C(condition, Treatment('true_heartbeat'))[T.{c}]"


def fit_lmm(df, extra_terms=""):
    """相対誤差 ~ 条件 × 時間長 + (1 | 参加者)。時間長は効果コーディングなので、
    条件の係数は「3つの時間長で平均した、true_heartbeatとの差」になる。"""
    import statsmodels.formula.api as smf
    formula = "rel_error ~ C(condition, Treatment('true_heartbeat')) * C(target, Sum)" + extra_terms
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return smf.mixedlm(formula, df, groups=df["pid"]).fit(reml=True)


def contrast(result, weights):
    """固定効果の線形結合（{パラメータ名: 重み}）を検定する。"""
    names = list(result.fe_params.index)
    L = np.zeros((1, len(names)))
    for name, w in weights.items():
        L[0, names.index(name)] = w
    t = result.t_test(L)
    est, se = float(np.squeeze(t.effect)), float(np.squeeze(t.sd))
    ci = np.squeeze(t.conf_int())
    return {"estimate": est, "se": se, "ci_low": ci[0], "ci_high": ci[1], "p": float(np.squeeze(t.pvalue))}


def main_contrasts(result):
    b = {c: cond_term(c) for c in ["fast_false", "slow_false", "no_vibration"]}
    return {
        "fast − slow（仮説の中心）": contrast(result, {b["fast_false"]: 1, b["slow_false"]: -1}),
        "fast − true": contrast(result, {b["fast_false"]: 1}),
        "slow − true": contrast(result, {b["slow_false"]: 1}),
        "心拍3条件平均 − 振動なし（仮説4）": contrast(result, {b["fast_false"]: 1 / 3, b["slow_false"]: 1 / 3, b["no_vibration"]: -1}),
    }


def paired_contrasts(trials):
    """主要分析（2026-11-11に混合モデルから変更、20名の本番実行前に決定）：参加者ごとの条件平均の差に対する対応のあるt検定。
    参加者を1単位とする。各参加者の条件平均は、提示時間ごとの平均をさらに平均したもの（版による試行数の違いを除く）。"""
    pm = participant_condition_means(trials)
    diffs = {
        "fast − slow（仮説の中心）": pm["fast_false"] - pm["slow_false"],
        "fast − true": pm["fast_false"] - pm["true_heartbeat"],
        "slow − true": pm["slow_false"] - pm["true_heartbeat"],
        "心拍3条件平均 − 振動なし（仮説4）": pm[HEARTBEAT_CONDITIONS].mean(axis=1) - pm["no_vibration"],
        # 探索的（2026-12-08追加、仮説2の非対称性）：等倍からの二方向の変化が釣り合うか。0なら対称
        "非対称性：fast + slow − 2×true（探索的）": pm["fast_false"] + pm["slow_false"] - 2 * pm["true_heartbeat"],
    }
    rows = []
    for label, d in diffs.items():
        d = d.dropna()
        n, m, sd = len(d), d.mean(), d.std(ddof=1)
        tres = stats.ttest_1samp(d, 0)
        half = stats.t.ppf(0.975, n - 1) * sd / np.sqrt(n)
        rows.append({"対比": label, "N": n, "平均差": m, "95%CI下限": m - half, "95%CI上限": m + half,
                     f"t({n - 1})": float(tres.statistic), "p": float(tres.pvalue), "dz": m / sd,
                     "差が正の人数": f"{int((d > 0).sum())}/{n}"})
    return pd.DataFrame(rows)


def participant_condition_means(trials):
    """参加者 × 条件の平均（提示時間ごとの平均をさらに平均）。行＝参加者、列＝条件。"""
    return (trials.groupby(["pid", "condition", "target"])["rel_error"].mean()
            .groupby(["pid", "condition"]).mean().unstack())


def saq_correlation(trials, completed, col, label):
    """仮説3の主要分析：SAQ得点と、参加者ごとの条件差（fast − slow など）のPearson相関。"""
    pm = participant_condition_means(trials)
    effects = {
        "fast − slow": pm["fast_false"] - pm["slow_false"],
        "fast − true": pm["fast_false"] - pm["true_heartbeat"],
        "slow − true": pm["slow_false"] - pm["true_heartbeat"],
    }
    saq = completed.set_index("pid")[col].dropna()
    rows = []
    for name, d in effects.items():
        both = pd.concat([saq, d.rename("d")], axis=1, join="inner").dropna()
        if len(both) < 4:
            continue
        r, p = stats.pearsonr(both[col], both["d"])
        rows.append({"条件差": name, "N": len(both), "r": r, "p": p})
    if not rows:
        return [f"- {label}：回答者が少ないため実行しない", ""]
    return [f"#### {label}（平均 {saq.mean():.1f}, SD {saq.std():.1f}）", "", fmt_table(pd.DataFrame(rows)), ""]


def saq_overall_correlation(trials, completed, col="saq_total28"):
    """探索的（2026-12-14追加、本人指示）：SAQ得点と、参加者ごとの全体の相対誤差（全振動条件）のPearson相関。
    Khoshnoud et al.（2024）の「SAQが高いほど長く再生する」との比較用。提示時間ごと（全条件の平均）と、提示時間の平均。"""
    saq = completed.set_index("pid")[col].dropna()
    by_target = trials.groupby(["pid", "target"])["rel_error"].mean().unstack()
    series = {f"{t:g}秒": by_target[t] for t in by_target.columns}
    series["3つの提示時間の平均"] = by_target.mean(axis=1)
    rows = []
    for name, d in series.items():
        both = pd.concat([saq, d.rename("d")], axis=1, join="inner").dropna()
        r, p = stats.pearsonr(both[col], both["d"])
        rows.append({"相対誤差": name, "N": len(both), "r": r, "p": p})
    return ["### 探索的：SAQ合計と全体の相対誤差（全振動条件）の相関", "", fmt_table(pd.DataFrame(rows)), ""]


def fe_selector(result, names):
    """指定した固定効果がすべて0という帰無仮説の制約行列（wald_test用。列は全パラメータ＝固定効果＋分散成分）。"""
    params = list(result.params.index)
    R = np.zeros((len(names), len(params)))
    for i, n in enumerate(names):
        R[i, params.index(n)] = 1
    return R


def omnibus_condition(result):
    names = [cond_term(c) for c in ["fast_false", "slow_false", "no_vibration"]]
    w = result.wald_test(fe_selector(result, names), scalar=True)
    return {"chi2": float(w.statistic), "df": len(names), "p": float(w.pvalue)}


def rm_anova(trials):
    from statsmodels.stats.anova import AnovaRM
    cell = trials.groupby(["pid", "condition", "target"], as_index=False)["rel_error"].mean()
    complete = cell.groupby("pid").filter(lambda g: len(g) == len(CONDITIONS) * len(DURATIONS))
    table = AnovaRM(complete, "rel_error", "pid", within=["condition", "target"]).fit().anova_table
    return add_greenhouse_geisser(table, complete)


def _orthonormal_contrasts(k):
    """k水準の要因について、平均と直交する正規直交な対比行列（k × (k-1)）。"""
    q, _ = np.linalg.qr(np.column_stack([np.ones(k), np.eye(k)[:, :k - 1]]))
    return q[:, 1:]


def _gg_epsilon(y, contrasts):
    """Greenhouse-Geisser のε。y は参加者 × 水準の行列、contrasts は正規直交な対比行列。"""
    s = np.cov(y @ contrasts, rowvar=False)
    s = np.atleast_2d(s)
    return float(np.trace(s) ** 2 / (s.shape[0] * np.trace(s @ s)))


def add_greenhouse_geisser(table, complete):
    """反復測定分散分析の表に、Greenhouse-Geisser のεと補正後の p を加える（2026-12-14追加）。"""
    from scipy import stats
    wide = complete.pivot_table(index="pid", columns=["condition", "target"], values="rel_error")
    wide = wide.reindex(columns=pd.MultiIndex.from_product([CONDITIONS, DURATIONS]))
    y = wide.to_numpy()  # 参加者 × (条件 × 提示時間)、条件が外側
    a, b = len(CONDITIONS), len(DURATIONS)
    ca, cb = _orthonormal_contrasts(a), _orthonormal_contrasts(b)
    avg_b = np.kron(np.eye(a), np.ones((b, 1)) / b)  # 提示時間で平均 → 条件
    avg_a = np.kron(np.ones((a, 1)) / a, np.eye(b))  # 条件で平均 → 提示時間
    eps = {
        "condition": _gg_epsilon(y @ avg_b, ca),
        "target": _gg_epsilon(y @ avg_a, cb),
        "condition:target": _gg_epsilon(y, np.kron(ca, cb)),
    }
    table = table.copy()
    table["GG epsilon"] = [eps[k] for k in table.index]
    table["Pr > F (GG)"] = [
        float(stats.f.sf(row["F Value"], row["Num DF"] * e, row["Den DF"] * e))
        for (_, row), e in zip(table.iterrows(), table["GG epsilon"])
    ]
    return table


def saq_moderation(trials, completed, col, label):
    """rel_error ~ 条件 × SAQ得点（中心化）+ 提示時間 + (1 | 参加者) の交互作用をレポート行として返す。"""
    import statsmodels.formula.api as smf
    saq = completed[["pid", col]].dropna()
    if len(saq) < 3:
        return [f"- {label}：回答者が{len(saq)}名のため実行しない（3名以上で実行）", ""]
    tr = trials.merge(saq, on="pid")
    tr["saq_c"] = tr[col] - tr[col].mean()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        fit = smf.mixedlm("rel_error ~ C(condition, Treatment('true_heartbeat')) * saq_c + C(target, Sum)", tr, groups=tr["pid"]).fit(reml=True)
    inter = [n for n in fit.params.index if ":saq_c" in n]
    w = fit.wald_test(fe_selector(fit, inter), scalar=True)
    rows = pd.DataFrame({"項": inter, "係数": fit.params[inter].values, "SE": fit.bse[inter].values, "p": fit.pvalues[inter].values})
    return [f"#### {label}（{len(saq)}名、平均 {saq[col].mean():.1f}, SD {saq[col].std():.1f}）", "",
            f"`rel_error ~ 条件 × SAQ（中心化）+ 提示時間 + (1 | 参加者)`。条件 × SAQ の交互作用（Wald検定）：χ²({len(inter)}) = {float(w.statistic):.2f}, p = {float(w.pvalue):.3f}", "",
            fmt_table(rows, "{:.4f}"), ""]


def group_exploration(trials, completed, col, label):
    """探索的分析：参加者のグループ（あり／なし）ごとに条件の対比を推定し、条件 × グループの交互作用を見る。
    グループの人数が少ないため、有意差ではなく推定値と信頼区間を記述的に示す。"""
    import statsmodels.formula.api as smf
    groups = completed[["pid", col]].dropna()
    groups = groups.assign(group=groups[col].astype(bool))
    counts = groups["group"].value_counts()
    lines = [f"### {label}", "", f"あり {counts.get(True, 0)}名 / なし {counts.get(False, 0)}名（判定不能 {len(completed) - len(groups)}名）", ""]
    if counts.get(True, 0) < 2 or counts.get(False, 0) < 2:
        return lines + ["各グループ2名以上で実行する。", ""]
    tr = trials.merge(groups[["pid", "group"]], on="pid")
    tr["group_c"] = tr["group"].astype(float) - tr["group"].astype(float).mean()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            fit = smf.mixedlm("rel_error ~ C(condition, Treatment('true_heartbeat')) * group_c + C(target, Sum)", tr, groups=tr["pid"]).fit(reml=True)
        inter = [n for n in fit.params.index if ":group_c" in n]
        w = fit.wald_test(fe_selector(fit, inter), scalar=True)
        lines += [f"`rel_error ~ 条件 × グループ（中心化）+ 提示時間 + (1 | 参加者)`。条件 × グループの交互作用（Wald検定、参考値）：χ²({len(inter)}) = {float(w.statistic):.2f}, p = {float(w.pvalue):.3f}", ""]
    except Exception as e:
        lines += [f"交互作用モデルは実行できませんでした：{e}", ""]
    for value, name in [(True, "あり"), (False, "なし")]:
        sub = tr[tr["group"] == value]
        try:
            lines += [f"#### {name}（{sub['pid'].nunique()}名）", "", fmt_contrasts(main_contrasts(fit_lmm(sub))), ""]
        except Exception as e:
            lines += [f"#### {name}（{sub['pid'].nunique()}名）", "", f"実行できませんでした：{e}", ""]
    return lines


def trial_order_exploration(trials):
    """探索的分析（2026-12-01追加）：ブロック内の試行順の効果。
    ブロック内の位置を 0（最初の試行）〜1（最後の試行）にそろえる（短時間版は6試行、精度重視版は9試行のため）。
    ①位置ごとの記述統計（前半・中盤・後半の3つに分け、参加者平均ベース）、
    ②rel_error ~ 条件 + 提示時間 + 位置 + (1 | 参加者) で位置の主効果（最初→最後の変化）、
    ③条件 × 位置の交互作用（条件によって試行順の効果が違うか。振動の効果がブロック内で強まるか; Patchitt et al., 2025）。"""
    import statsmodels.formula.api as smf
    tr = trials.copy()
    n_block = tr["protocol"].map(lambda p: TRIALS_PER_CELL[p] * len(DURATIONS))
    tr["pos"] = (tr["trial"] - 1) / (n_block - 1)
    tr["third"] = pd.cut(tr["pos"], [-0.01, 1 / 3 - 1e-9, 2 / 3 - 1e-9, 1.01], labels=["前半", "中盤", "後半"])
    desc = (tr.groupby(["pid", "condition", "third"], observed=True)["rel_error"].mean()
              .groupby(["condition", "third"], observed=True).mean().unstack("third").reindex(CONDITIONS).reset_index())
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        fit_main = smf.mixedlm("rel_error ~ C(condition, Treatment('true_heartbeat')) + C(target, Sum) + pos", tr, groups=tr["pid"]).fit(reml=True)
        fit_int = smf.mixedlm("rel_error ~ C(condition, Treatment('true_heartbeat')) * pos + C(target, Sum)", tr, groups=tr["pid"]).fit(reml=True)
    pos_main = contrast(fit_main, {"pos": 1})
    inter = [n for n in fit_int.params.index if n.endswith(":pos")]
    w = fit_int.wald_test(fe_selector(fit_int, inter), scalar=True)
    slopes = {"true_heartbeat": contrast(fit_int, {"pos": 1})}
    for c in ["fast_false", "slow_false", "no_vibration"]:
        slopes[c] = contrast(fit_int, {"pos": 1, f"{cond_term(c)}:pos": 1})
    slope_rows = pd.DataFrame([{"condition": c, **v} for c, v in slopes.items()])
    return ["## 4.8 探索的分析：ブロック内の試行順", "",
            "ブロック内の位置を 0（最初の試行）〜1（最後の試行）にそろえた（短時間版6試行・精度重視版9試行）。", "",
            "### 位置ごとの相対誤差（前半・中盤・後半、参加者平均ベース）", "", fmt_table(desc), "",
            "### 試行順の主効果",
            "", "`rel_error ~ 条件 + 提示時間 + 位置 + (1 | 参加者)`。位置の係数は、ブロックの最初の試行から最後の試行までの相対誤差の変化。", "",
            f"- 位置：{pos_main['estimate']:+.3f} [{pos_main['ci_low']:+.3f}, {pos_main['ci_high']:+.3f}], p = {pos_main['p']:.3f}", "",
            "### 条件 × 位置の交互作用", "",
            f"`rel_error ~ 条件 × 位置 + 提示時間 + (1 | 参加者)`。交互作用（Wald検定）：χ²({len(inter)}) = {float(w.statistic):.2f}, p = {float(w.pvalue):.3f}", "",
            "条件ごとの位置の傾き（最初→最後の変化）：", "", fmt_table(slope_rows), ""]


# ===== 出力 =====
def fmt_table(df, floatfmt="{:.3f}"):
    cols = list(df.columns)
    lines = ["| " + " | ".join(map(str, cols)) + " |", "|" + "---|" * len(cols)]
    for _, row in df.iterrows():
        cells = [floatfmt.format(v) if isinstance(v, (float, np.floating)) and not pd.isna(v) else ("" if pd.isna(v) else str(v)) for v in row]
        lines.append("| " + " | ".join(cells) + " |")
    return "\n".join(lines)


def fmt_seconds_table(trials):
    """論文の表4.3：提示時間ごとに、平均再生時間・平均誤差（秒、相対誤差）・平均絶対誤差を条件別に示す。
    参加者ごとに条件×提示時間のセルで平均してから、参加者間で平均する（主要分析と同じ集計）。"""
    t = trials.assign(err=trials["reproduced"] - trials["target"])
    t = t.assign(abs_err=t["err"].abs())
    cell = t.groupby(["pid", "condition", "target"])[["reproduced", "err", "abs_err", "rel_error"]].mean()
    g = cell.groupby(["target", "condition"]).mean()
    sign = lambda v, d: ("+" if v > 0 else "−" if v < 0 else "±") + f"{abs(v):.{d}f}"
    lines = ["| 提示時間 | 指標 | " + " | ".join(CONDITIONS) + " |", "|" + "---|" * (len(CONDITIONS) + 2)]
    for target in DURATIONS:
        rows = [("平均再生時間（秒）", lambda r: f"{r['reproduced']:.2f}"),
                ("平均誤差（秒）[相対誤差]", lambda r: f"{sign(r['err'], 2)} [{sign(r['rel_error'] * 100, 1)}%]"),
                ("平均絶対誤差（秒）", lambda r: f"{r['abs_err']:.2f}")]
        for i, (label, f) in enumerate(rows):
            cells = [f(g.loc[(target, c)]) if (target, c) in g.index else "" for c in CONDITIONS]
            lines.append(f"| {f'{target:g}秒' if i == 0 else ''} | {label} | " + " | ".join(cells) + " |")
    return "\n".join(lines)


def fmt_pairwise_by_duration(trials):
    """論文の表4.7：4条件の全6対について、提示時間ごとの相対誤差の差と、その3つの平均を示す。"""
    cell = trials.groupby(["pid", "condition", "target"])["rel_error"].mean().unstack(["condition", "target"])
    order = ["fast_false", "slow_false", "true_heartbeat", "no_vibration"]
    sign = lambda v: ("+" if v > 0 else "−" if v < 0 else "±") + f"{abs(v) * 100:.1f}%"
    lines = ["| 対比 | " + " | ".join(f"{t:g}秒" for t in DURATIONS) + " | 3つの平均 |", "|" + "---|" * (len(DURATIONS) + 2)]
    for a, b in combinations(order, 2):
        diffs = [(cell[(a, t)] - cell[(b, t)]).dropna() for t in DURATIONS]
        avg = (cell[a].mean(axis=1) - cell[b].mean(axis=1)).dropna()
        cells = [f"{sign(d.mean())}（{int((d > 0).sum())}/{len(d)}）" for d in diffs + [avg]]
        lines.append(f"| {a} − {b} | " + " | ".join(cells) + " |")
    return "\n".join(lines)


def fmt_contrasts(cons):
    df = pd.DataFrame([{"対比": k, "推定値": v["estimate"], "SE": v["se"],
                        "95%CI下限": v["ci_low"], "95%CI上限": v["ci_high"], "p": v["p"]} for k, v in cons.items()])
    return fmt_table(df)


def plot_condition_duration(trials, path, blind):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "MS Gothic", "sans-serif"]

    pmeans = trials.groupby(["pid", "condition", "target"])["rel_error"].mean().reset_index()
    summary = pmeans.groupby(["condition", "target"])["rel_error"].agg(["mean", "sem"]).reset_index()

    fig, ax = plt.subplots(figsize=(6.4, 4.2), dpi=200)
    offsets = dict(zip(CONDITIONS, [-0.3, -0.1, 0.1, 0.3]))
    end_labels = []
    for cond in CONDITIONS:
        color, marker, ls, label = CONDITION_STYLE[cond]
        s = summary[summary["condition"] == cond].sort_values("target")
        x = s["target"] + offsets[cond]
        ax.errorbar(x, s["mean"], yerr=s["sem"], color=color, marker=marker, linestyle=ls,
                    linewidth=2, markersize=8, capsize=3, markeredgecolor="white", markeredgewidth=1.5, label=label)
        end_labels.append([s["mean"].iloc[-1], label])
    # 右端の直接ラベル：重ならないよう、y順に並べて最小間隔をあける
    ymin, ymax = ax.get_ylim()
    gap = (ymax - ymin) * 0.06
    end_labels.sort(key=lambda t: t[0])
    for i in range(1, len(end_labels)):
        end_labels[i][0] = max(end_labels[i][0], end_labels[i - 1][0] + gap)
    for y, label in end_labels:
        ax.text(12.75, y, label, va="center", fontsize=8, color="#333333")
    ax.axhline(0, color="#999999", linewidth=1)
    ax.set_xticks(DURATIONS, [f"{int(d)}秒" for d in DURATIONS])
    ax.set_xlim(2.8, 14.6)
    ax.set_xlabel("提示時間")
    ax.set_ylabel("相対誤差（再生−提示）/提示")
    ax.spines[["top", "right"]].set_visible(False)
    ax.grid(axis="y", color="#e5e5e5", linewidth=0.8)
    ax.set_axisbelow(True)
    ax.legend(frameon=False, fontsize=8, loc="lower left")
    title = "条件×提示時間の相対誤差（平均±SE、参加者平均ベース）"
    if blind:
        title += "\n【BLIND：条件ラベルはシャッフル済み】"
    ax.set_title(title, fontsize=10)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    ap.add_argument("--blind", action="store_true", help="条件ラベルを参加者ごとにシャッフルして実行する（動作確認用）")
    ap.add_argument("--seed", type=int, default=0, help="--blind のシャッフルの乱数シード")
    args = ap.parse_args()

    participants, trials, ratings = build_dataset(args.data_dir, args.blind, args.seed)
    completed = participants[participants["completed"]]
    if not args.blind and len(completed) < TARGET_N:
        sys.exit(f"完了者が{len(completed)}名で、最終N（{TARGET_N}名）に達していません。"
                 "途中で検定しない方針のため、--blind でのみ実行できます。")
    trials = trials[trials["pid"].isin(completed["pid"])]
    ratings = ratings[ratings["pid"].isin(completed["pid"])]
    # 再生時間が MIN_REPRODUCED_SEC 未満の試行（キーの押し間違い）を全分析から除外する
    too_short = trials[trials["reproduced"] < MIN_REPRODUCED_SEC]
    trials = trials[trials["reproduced"] >= MIN_REPRODUCED_SEC]
    trials = trials.merge(completed[["pid", "protocol", "ble", "initial_cohort", "counted"]], on="pid")
    # 再生/提示が EXTREME_RATIO の範囲外の試行（課題に取り組めていない試行）も除外する（2026-11-11決定、20名の本番実行前）。
    # （2026-12-01、除外しない場合の感度分析は本人判断で削除）
    ratio = trials["reproduced"] / trials["target"]
    is_extreme = (ratio < EXTREME_RATIO[0]) | (ratio > EXTREME_RATIO[1])
    extreme = trials[is_extreme]
    trials = trials[~is_extreme]

    OUTPUT_DIR.mkdir(exist_ok=True)
    report = []
    mode = "BLIND（条件ラベルを参加者ごとにシャッフル。結果は本当の条件差ではない）" if args.blind else "本番（実際の条件ラベル）"
    report += [f"# 分析レポート", "", f"- 実行日時：{datetime.now():%Y-%m-%d %H:%M}", f"- モード：**{mode}**",
               f"- 完了者：{len(completed)}名（最終N={TARGET_N}）、分析試行数：{len(trials)}", ""]

    # --- 4.1 取得データの概要 ---
    pt = completed[["pid", "protocol", "n_trials", "ble", "initial_cohort", "counted", "music_any", "percussion_any", "music_level", "music_ongoing", "saq_total28", "saq_visceral", "saq_somatic", "saq_source"]]
    report += ["## 4.1 取得データの概要", "", fmt_table(pt, "{:.0f}"), ""]
    if len(participants) > len(completed):
        report += [f"未完了のため除外：{', '.join(participants.loc[~participants['completed'], 'pid'])}", ""]
    report += [f"- 版：短時間版 {(pt['protocol'] == 'short').sum()}名 / 精度重視版 {(pt['protocol'] == 'precision').sum()}名",
               f"- 秒数を数えたと回答：{int(pt['counted'].fillna(False).sum())}名",
               f"- 楽器経験あり：{int(pt['music_any'].fillna(False).sum())}名（うち打楽器経験あり {int(pt['percussion_any'].fillna(False).sum())}名）",
               f"- SAQ：実験時 {(pt['saq_source'] == 'session').sum()}名 / 事後 {(pt['saq_source'] == 'posthoc').sum()}名 / 未回答 {(pt['saq_source'] == 'missing').sum()}名",
               f"- 条件順序の使用回数：" + ", ".join(f"{k}: {v}" for k, v in completed["condition_order"].value_counts().items()), ""]
    report += [f"- 除外した試行（再生時間 < {MIN_REPRODUCED_SEC}秒、キーの押し間違い）：{len(too_short)}試行"
               + (f"（{', '.join(f'{k}: {v}' for k, v in too_short['pid'].value_counts().sort_index().items())}）" if len(too_short) else ""),
               f"- 除外した極端な試行（再生/提示 < {EXTREME_RATIO[0]} または > {EXTREME_RATIO[1]}、上の除外後）：{len(extreme)}試行"
               + (f"（{', '.join(f'{r.pid} {r.condition} {r.target:.0f}秒→{r.reproduced:.2f}秒' for r in extreme.itertuples())}）" if len(extreme) else ""), ""]

    # --- 4.2 操作チェック：心拍らしさの評定 ---
    report += ["## 4.2 操作チェック：心拍らしさの評定（1〜5）", ""]
    if not ratings.empty:
        rdesc = ratings.groupby("condition")["hb_rating"].agg(["mean", "std", "count"]).reindex(HEARTBEAT_CONDITIONS).reset_index()
        report += [fmt_table(rdesc), ""]
        wide = ratings.pivot(index="pid", columns="condition", values="hb_rating").dropna()
        if len(wide) >= 3 and set(HEARTBEAT_CONDITIONS) <= set(wide.columns):
            fr = stats.friedmanchisquare(*[wide[c] for c in HEARTBEAT_CONDITIONS])
            report += [f"- Friedman検定（3条件、{len(wide)}名）：χ²(2) = {fr.statistic:.2f}, p = {fr.pvalue:.3f}"]
        # 評定と時間再生誤差の関係：反復測定相関（rmcorr; Bakdash & Marusich, 2017）。
        # 参加者内で中心化したうえで、自由度を「観測数 − 参加者数 − 1」とする（51件を独立とみなすとpが小さく出すぎる。2026-11-10修正）
        cm = trials.groupby(["pid", "condition"])["rel_error"].mean().reset_index().merge(ratings, on=["pid", "condition"])
        if len(cm) >= 5:
            for col in ["rel_error", "hb_rating"]:
                cm[col + "_w"] = cm[col] - cm.groupby("pid")[col].transform("mean")
            r = float(np.corrcoef(cm["hb_rating_w"], cm["rel_error_w"])[0, 1])
            dfree = len(cm) - cm["pid"].nunique() - 1
            p = 2 * stats.t.sf(abs(r) * np.sqrt(dfree / (1 - r ** 2)), dfree) if dfree > 0 and abs(r) < 1 else np.nan
            report += [f"- 心拍らしさ × 相対誤差（反復測定相関 rmcorr）：r = {r:.3f}, df = {dfree}, p = {p:.3f}（{cm['pid'].nunique()}名 × 条件）"]
        report += [""]
    else:
        report += ["評定データなし。", ""]

    # --- 4.3 条件ごとの記述統計 ---
    pmeans = trials.groupby(["pid", "condition", "target"])["rel_error"].mean().reset_index()
    desc = pmeans.groupby(["condition", "target"])["rel_error"].agg(["mean", "std", "count"]).reset_index()
    desc["condition"] = pd.Categorical(desc["condition"], CONDITIONS)
    desc = desc.sort_values(["condition", "target"])
    desc["target"] = desc["target"].astype(int)
    overall = pmeans.groupby(["pid", "condition"])["rel_error"].mean().groupby("condition").agg(["mean", "std"]).reindex(CONDITIONS).reset_index()
    report += ["## 4.3 条件ごとの時間再生誤差（記述統計：相対誤差、参加者平均ベース）", "", "### 条件 × 提示時間", "", fmt_table(desc), "",
               "### 条件（3つの提示時間で平均）", "", fmt_table(overall), "", "![](fig_condition_duration.png)", ""]
    report += ["### 提示時間ごとの再生時間と誤差（秒）", "",
               "論文の表4.3用。参加者ごとに条件×提示時間のセルで平均し、その参加者間の平均。誤差＝再生−提示（秒）、[ ]内は相対誤差。", "",
               fmt_seconds_table(trials), ""]
    plot_condition_duration(trials, OUTPUT_DIR / "fig_condition_duration.png", args.blind)

    # --- 4.4 主要分析：線形混合効果モデル ---
    # 主要分析は参加者平均にもとづく（2026-11-11に混合モデルから変更。20名の本番実行前）
    report += ["## 4.4 主要分析：偽心拍条件の効果（参加者平均）", ""]
    try:
        aov = rm_anova(trials).reset_index().rename(columns={"index": "要因"})
        report += ["### 反復測定分散分析（条件 × 提示時間、参加者×条件×提示時間の平均値）", "", fmt_table(aov), ""]
    except Exception as e:  # データが少なすぎる場合など
        report += ["### 反復測定分散分析", "", f"実行できませんでした：{e}", ""]
    report += [f"### 対比：対応のあるt検定（{trials['pid'].nunique()}名）", "",
               "各参加者の条件平均（提示時間ごとの平均をさらに平均）の差を、参加者を1単位として検定する。dz = 平均差 / 差のSD。", "",
               fmt_table(paired_contrasts(trials)), ""]

    # --- 4.5 SAQによる調整効果 ---
    report += ["## 4.5 SAQによる調整効果", "",
               "主要分析：SAQ得点と、参加者ごとの条件差（条件平均の差）のPearson相関。", ""]
    report += saq_correlation(trials, completed, "saq_total28", "SAQ合計（28項目）")
    report += ["### 探索的：SAQの2因子別（Longarzo et al., 2015。項目30は両因子に含む）", ""]
    report += saq_correlation(trials, completed, "saq_visceral", "F1 内臓感覚（15項目）")
    report += saq_correlation(trials, completed, "saq_somatic", "F2 体性感覚（14項目）")
    report += saq_overall_correlation(trials, completed)

    # --- 4.6 感度分析 ---
    report += ["## 4.6 感度分析（主要分析の対比が以下の条件で変わるか）", ""]
    subsets = {
        "① 短時間版のみ（精度重視版を除外）": trials[trials["protocol"] == "short"],
        "② 秒数を数えた参加者を除外": trials[trials["counted"] != True],
    }
    for label, df in subsets.items():
        n = df["pid"].nunique()
        if n < 3:
            report += [f"### {label}", "", f"実行しない（該当 {n}名）", ""]
            continue
        report += [f"### {label}（{n}名）", "", fmt_table(paired_contrasts(df)), ""]
    # ③ 線形混合効果モデル（全試行）。2026-11-17に4.4・4.5節の補助分析から感度分析へ移した
    # （2026-12-01、接続の修正は課題中の処理を変えていないため「BLE修正後のみ」の感度分析を削除し、番号を繰り上げた）
    main_fit = fit_lmm(trials)
    om = omnibus_condition(main_fit)
    report += ["### ③ 線形混合効果モデル（全試行）", "",
               "`rel_error ~ 条件（基準：true_heartbeat）× 提示時間（効果コーディング）+ (1 | 参加者)`、REML推定。"
               "ランダム切片のみで条件の効果の個人差を含まないため、pは主要分析より小さめに出うる。", "",
               f"- 条件の主効果（Wald検定）：χ²({om['df']}) = {om['chi2']:.2f}, p = {om['p']:.3f}", "",
               fmt_contrasts(main_contrasts(main_fit)), "",
               "<details><summary>モデルの全係数</summary>", "", "```", str(main_fit.summary()), "```", "</details>", ""]
    report += ["#### 条件 × SAQ交互作用（仮説3）", ""]
    report += saq_moderation(trials, completed, "saq_total28", "SAQ合計（28項目）")

    # --- 4.7 探索的分析 ---
    cv = trials.groupby(["pid", "target"])["reproduced"].agg(lambda x: x.std() / x.mean()).groupby("target").agg(["mean", "std"]).reset_index()
    bias = pmeans.groupby(["pid", "target"])["rel_error"].mean().groupby("target").agg(["mean", "std"]).reset_index()
    bias["target"] = bias["target"].astype(int)
    cv["target"] = cv["target"].astype(int)
    report += ["## 4.7 探索的分析：提示時間ごとの偏りとばらつき", "", "### 提示時間ごとの偏り（相対誤差、全条件）", "", fmt_table(bias), "",
               "### 提示時間ごとのばらつき（変動係数 CV = SD/M、参加者ごとに算出）", "", fmt_table(cv), ""]
    # 提示時間ごとの全6対の差（旧・論文の表4.7）は2026-12-01に論文から削除したため出力しない（fmt_pairwise_by_duration は残す）
    report += trial_order_exploration(trials)
    report += ["## 4.9 探索的分析：打楽器経験", "",
               "人数が少ないため、グループごとの対比の推定値と95%信頼区間を記述的に示す（有意差は主張しない）。", ""]
    # 楽器経験の有無は2026-12-01に削除（17名中12名が経験ありで偏るため。本人判断）
    report += group_exploration(trials, completed, "percussion_any", "打楽器経験の有無（ドラム・パーカッション、期間を問わない）")

    participants.drop(columns=["key"]).to_csv(OUTPUT_DIR / "participants.csv", index=False, encoding="utf-8-sig")
    trials.to_csv(OUTPUT_DIR / "trials.csv", index=False, encoding="utf-8-sig")
    (OUTPUT_DIR / "report.md").write_text("\n".join(report), encoding="utf-8")
    print(f"完了：{OUTPUT_DIR / 'report.md'}（モード：{'BLIND' if args.blind else '本番'}）")


if __name__ == "__main__":
    main()
