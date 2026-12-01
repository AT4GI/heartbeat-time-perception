# heartbeat-time-perception（偽心拍振動×時間再生課題）

## 概要

偽心拍振動（Woojer Strap Edge）が時間再生課題に与える影響を検証する実験システム。
ベイズ的時間推定モデルに基づき、SAQスコア（自覚的身体意識）との相関を検討する。

## ファイル構成

```
heartbeat-time-perception/
├── supercollider/
│   └── woojer_heartbeat.scd      # Woojer用振動パッチ（SuperCollider）
├── scripts/
│   └── woojer_controller.py      # HW706→OSC→SuperCollider制御
├── heart_time_experiment/
│   └── time_reproduction.py      # PsychoPy時間再生課題（短時間版／精度重視版を起動時に選択）
└── README.md
```

## セットアップ

### 必要なもの
- Woojer Strap Edge（Bluetooth接続）
- CooSpo HW706（BLE心拍センサー）
- SuperCollider
- Python 3.8以上

### インストール

```bash
pip install bleak python-osc psychopy
```

## 使い方

### 1. SuperColliderを起動
`supercollider/woojer_heartbeat.scd` を開いて全選択→Ctrl+Enter

### 2. Woojerを接続
パソコンのBluetooth設定でWoojer Strap Edgeに接続し、
音声出力を「Woojer Strap Edge」に設定する

### 3. woojer_controllerを起動
```bash
python scripts/woojer_controller.py
```

### 4. 実験を起動
`python`コマンドがpsychopy未インストールの環境を指している場合があるため、
PsychoPy本体に同梱されたPythonを明示して実行する（PowerShell）
```powershell
& "C:\Program Files\PsychoPy\python.exe" heart_time_experiment\time_reproduction.py
```

起動後の参加者情報ダイアログの「版 / Protocol」で、実験者が版を選ぶ。
- 短時間版：各セル2試行（既定）
- 精度重視版：各セル3試行。参加者が十分な時間を確保できる場合に選ぶ

同じダイアログの「記録先 / Save to」で「テスト」を選ぶと、記録は`heart_time_experiment/data_test/`に保存され、
本番の`data/`（参加者番号・条件順序・分析）には混ざらない。動作確認や練習ではこちらを選ぶ。

参加者番号は版ごとに別々に採番される（精度重視版のファイル名には`_precision`が付く）。
条件順序は、両版を合わせた完了者の中で最も使われていない順序が選ばれる。

## 実験条件

| 条件 | 振動の内容 | 教示 |
|------|-----------|------|
| A: true_heartbeat | 等倍の心拍 | 「あなたの心拍です」 |
| B: fast_false | 速い偽心拍（+X%）| 「あなたの心拍です」 |
| C: slow_false | 遅い偽心拍（-X%）| 「あなたの心拍です」 |
| D: control | 等倍の振動 | 「規則的な振動です」 |

※ X%はパイロット実験で決定する

## パイロット実験（ズレ幅決定）

`woojer_controller.py` を起動してコマンド `p` を入力すると、
5%〜25%のズレ幅を順番に提示するパイロットモードが起動する。

## 分析（第4章）

`analysis/analyze.py` が論文草稿3.8節の分析計画（線形混合効果モデル・操作チェック・感度分析など）を実行し、
`analysis/output/` にレポート（report.md）・図・集計CSVを出力する（出力は.gitignore対象、参加者名は出さずS01/P01形式のIDのみ）。

```powershell
pip install -r analysis/requirements.txt
python analysis/analyze.py --blind   # 条件ラベルをシャッフルして動作確認（結果は本当の条件差ではない）
python analysis/analyze.py           # 本番（完了者が最終N=20名に達するまでは実行できない）
```

## 注意事項

- ズレ幅（fast_false/slow_false の倍率）はパイロット実験で確定してから
  `woojer_controller.py` の `CONDITION_MULTIPLIERS` に設定する
- SAQ（全35項目）は全試行終了後、デブリーフィングの質問に続けて実施する（`debrief.py` → `saq.py`、結果は`data/saq-*.csv`）
- 既存参加者に後からSAQだけ回答してもらう場合は`saq.py`を単独で起動する（ファイル名に`_posthoc`が付く）
  ```powershell
  & "C:\Program Files\PsychoPy\python.exe" heart_time_experiment\saq.py
  ```
- デブリーフィングで「数を数えたか」を確認する。数えていた参加者は主要分析では除外せず、感度分析でのみ除外する

## 卒論作品

偽心拍のテンポを体験者が操作し、時計の進み方の変化を見る作品は `artwork/` にある。考え方・根拠・起動方法は [artwork/README.md](artwork/README.md)。
