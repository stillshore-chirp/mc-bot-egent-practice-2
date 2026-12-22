# テストと確認

[検証記録の保存・再集計・公開](../evaluation/README.md)で、原本の保管と過去の比較方法を確認できます。

## 全機能の検証手順

既存・新規のどの課題でも、Node.js 24.24.0 以上の24系と Python 3 を使う。通常は `nvm install && nvm use`、`npm ci` の順に準備する。検証用データは作業ツリーごとに分ける。

```mermaid
flowchart TD
    A[基点からの変更と未追跡ファイル] --> B{影響を追跡できるか}
    B -->|局所| C[依存先を使うテストと関連回帰]
    B -->|共有・不明・削除| D[広域検査]
    C --> E[開発中の検査]
    D --> E
    E --> F{Paperの検証範囲}
    F -->|局所| G[該当する場面の証跡を照合]
    F -->|連続| H[今回の証跡がなければ未確認と表示]
    G --> I[提出検査とPR・mainのCI]
    H --> I
    I --> J[行動課題の受入は通常運転と必要な実地証跡で別途判定]

```

| 時点                 | コマンド                                       | 結果の扱い                                                                                                                |
| -------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 編集の途中           | `npm test`                                     | 差分からオフライン試験を選ぶ。連続試験は起動しない。                                                                      |
| 範囲の確認           | `npm run test:plan` と `npm run behavior:plan` | 試験名と選定理由を出す。Paperは起動しない。                                                                               |
| 提出前               | `npm run verify`                               | 保存記録を検査し、選定したテストをキャッシュなしで実行。局所試験の不足は失敗、連続試験の未確認は通知。Paperは起動しない。 |
| 統合受入（別途実施） | `npm run test:all`                             | 証跡確認を含む全Vitest。行動の統合時は `npm run test:behavior` で一連の生活も確認。                                       |

既定の基点は `origin/main` と HEAD の共通祖先。差分にはステージ前後と未追跡ファイルを含む。マージ後に手元で再現する場合は直前の main の40桁の版を `BEHAVIOR_BASE` に指定する。基点を取得できなければ広く検査する。GitHub の PR ではマージ後のツリーとマージ先、main では push 前後を比較する。

[試験選択](../scripts/selected-tests.ts)は `tests/**/*.test.ts` を探索し、相対 import、再エクスポート、試験ヘルパーから利用側をたどる。ソースを直接読む試験は、ファイル内に記したパス（一覧・相対指定を含む）も選択と再利用の入力に含める。描画・操作・行動に関係する回帰試験を加える。設定、権限、共通実行基盤、未知の依存、テストに到達できない変更では全件へ拡大する。外部入力、動的な読込み、実行順依存を導入するときは、選択試験を追加して保守的な判定を維持する。

ローカルでは作業ツリー単位で同種の試験を直列化し、待機後に再判定する。通常の `npm test` は選択範囲・入力内容・依存導入状態・ランタイムと関連設定が一致する24時間以内の成功を再利用する。記録は `data/verification/` に置く。引数付きの実行・提出検査・CIはこの結果に依存しない。CIに手元のキャッシュを送らない。

変更した領域の静的検査を節目に実施する。lint・format は内容ベース、型検査は増分情報を使う。配布内容に影響する変更ではビルドと出力の独立照合を対にする。

```bash
npm run audit:moderate
npm run format:check
npm run lint
npm run typecheck
npm run check:assets
npm run build
npm run check:assets:dist
```

Pythonの検証はCIと同じPython 3.14の仮想環境で実行します。
同梱のpipには[修正前の版](https://github.com/advisories/GHSA-qwm4-qh6w-59xr)が含まれる場合があるため、先に更新します。

```bash
python3.14 -m venv .venv
.venv/bin/python -m pip install --only-binary=:all: --upgrade pip==26.3.1
.venv/bin/python -m pip install --only-binary=:all: -r requirements-agent-harness.txt
.venv/bin/python -m pytest -q tests/governance
```

`npm run preflight:local -- --server-dir <server-dir> --expected-mode survival --expected-difficulty normal` はloopback限定のserver設定とowner profile metadataをread-onlyで検査します。serverやworldを書き換えません。26.3の保存先と従来の保存先に対応し、サーバー既定値、利用者、Botの保存済みモードを別々に表示します。新しい保存先がある場合は、古いファイルで不明な値を補いません。現在のモードは接続後の観測で確認します。

## 観測と記憶の処理時間

`npm run bench:companion` はサーバーや外部APIへ接続せず、Java版1.21.11の49チャンクを使ってMineflayerの通常観測・近距離観測・原木探索を計測します。
SQLiteではメモリ上に合成した5,000件を用い、検索、直近の観測記憶4種の取得、20件単位の新規記憶の保存を測ります。会話履歴の追記と状態取得も個別に計測します。

各処理を5回実行してから25回（履歴と状態は100回）計測し、中央値と95パーセンタイルをミリ秒で表示します。
前後の比較には同じ計測スクリプト、Node.js、依存パッケージ、マシンを使い、他の高負荷処理と重ならない時間帯に複数回実行してください。
環境に左右される時間はCIの合否に使いません。探索結果・順序は `tests/unit/block-search.test.ts` でMineflayerと比較し、記憶の順位・保持と索引の移行は `tests/unit/companion-store.test.ts` で確認します。

## 証拠の境界

| 確認                    | 根拠になること                                               | 根拠にならないこと                        |
| ----------------------- | ------------------------------------------------------------ | ----------------------------------------- |
| unit / integration      | 型、store、runtime、接続、HTTP契約のコード動作               | 実Minecraftの到達性やLLMの結果            |
| build / typecheck       | 対象HEADがコンパイルできること                               | ゲーム内操作の成功                        |
| isolated acceptance     | 新規copyの限定シナリオでBodyの結果とserver状態を照合したこと | 元worldの安全性、長期安定性、全操作の成功 |
| live Minecraft / OpenAI | 実環境で明示的に確認した操作と観測                           | 未実施ケースや将来の無条件保証            |

ゲーム操作の成功は、PlayerBodyの結果とMinecraft側の状態で別々に確認します。LLMが計画したこと、chatを送ったこと、停止を受け付けたことだけでは完了しません。実環境の確認手順は [ai-player-e2e](ai-player-e2e.md) を参照してください。

## CI

[分類器](../scripts/classify_verification_inputs.py)は製品、運用規則、ワークフローの検査を選ぶ。未分類入力は全検査に広げ、分類が解決するまで合格にしない。新しい Python 試験は `tests/governance/test_*.py` に置く。専用ジョブで実施する試験は重ねて起動しない。

- PR作成、コード更新、再開、マージ先変更、main 反映で差分を判定する。説明だけの編集では別のワークフローで終了指定・必要な参照を確認する。製品検査を取り消さず、Ready 化でも再起動しない。
- ソースの権利検査は全変更で行う。製品ジョブでは依存監査を導入前に行い、npm の取得キャッシュを使う。文書だけならコード検査を省き、配布物に影響しない単体試験だけならビルドと出力照合を省く。製品コード・配布入力の変更では両方を実施する。
- [Paper 証跡](ai-governance/15-behavior-evidence.md)の破損、観測値や終了処理の不備、局所試験の証跡不足は失敗とする。連続試験の版違い・期限切れは `continuous: pending` として記録し、PR・mainの必須検査を続ける。CIの成功から通常ワールドでの達成を判定しない。
