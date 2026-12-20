# テストと確認

[検証記録の保存・再集計・公開](../evaluation/README.md)で、原本の保管と過去の比較方法を確認できます。

## 現行ローカル検証

```bash
npm run audit:moderate
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

`npm test` はoffline unit / integration suiteです。`npm run test:e2e` は隔離されたローカルMinecraft server copyを使う確認を起動します。実ゲームでの観測がない場合、これらの結果を実Minecraft / OpenAIの成功証拠として扱いません。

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

変更pathは `scripts/classify_verification_inputs.py` で `product`、`governance`、`workflow_contract` に分類します。不明なpathはfail closedで全gateを選びます。Product gateはformat、lint、typecheck、テスト、build、中程度以上の脆弱性の監査を実行します。CI成功はコード検証の証拠であり、Minecraft worldの証拠ではありません。
