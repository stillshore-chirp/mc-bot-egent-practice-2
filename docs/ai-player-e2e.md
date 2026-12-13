# 実Minecraftでの確認

この文書は現行の確認範囲と証拠境界を示します。過去のE2E runner、tool/skill runtime、trace artifactは削除済みで、過去runの結果は現行HEADの機能を証明しません。

## 現行の確認方法

- `npm test` はfake providerとfake Bodyを使うofflineのunit / integration testです。
- `npm run test:e2e` は専用のPaper server JARとEULAファイルを受け取り、一時directoryにloopback限定のserverを作って、MineflayerClientとPlayerBodyの限定操作を確認します。provider呼び出しは行いません。実行時の秘密出力やserverログ本文は報告せず、許可された一時作業領域だけで扱います。
- `npm run preflight:local` はowner identity、server mode、loopbackとport設定をread-onlyで確認します。
- 通常の `npm start` は実Minecraft接続とOpenAI Responses APIを使います。起動ログ、LLM応答、Body操作受付だけではゲーム内の成果を証明しません。

## 実環境の結果を記録する場合

対象server、world、database、owner identity、Bot identityをread-onlyで相関し、別の新規copyで試します。稼働中のworldやdatabaseをコピーせず、検証前後の通常停止と復旧可能性を確認します。実worldへ変更を加える場合は、依頼の対象・変更・復旧範囲に含まれる場合だけ進めます。

各シナリオで、次を別々に記録します。

1. serverがlistenし、Botが接続したこと
2. owner chatがRuntimeに認証されたこと
3. PlayerBodyの操作結果
4. Minecraft側の位置、状態、inventory、world readback
5. stopやshutdown後に入力・listener・owned processが終了したこと

実行したHEAD、world区分、操作名、観測値の集約、cleanup結果、未確認事項を記録します。アカウント名、座標、会話、接続先、seed、API key、raw logは公開artifactへ含めません。成功した局所シナリオを他の操作、別world、長期運用へ一般化しません。

current e2eとbody acceptanceの違いは [testing](testing.md)、実操作の成功条件は [PlayerBody](player-body.md) を参照してください。

## 自律作業場試験

`COMPANION_SMOKE_RESTART=1` も指定すると、作業途中にowner停止を入れ、RuntimeとSQLiteを開き直して停止状態を確認し、再開を指示します。

`COMPANION_SMOKE_BIRCH=1` で原木の樹種をシラカバに変え、位置も反対側へ移します。

通常の `COMPANION_SMOKE_SERVER_JAR` と `COMPANION_SMOKE_EULA_FILE` に加え、`COMPANION_SMOKE_FIELDWORK=1` を設定して `npm run test:e2e` を実行します。Paper 1.21.11用です。既にあるMojang配布物は `COMPANION_SMOKE_MOJANG_JAR` で指定できます。

一時的な平地に採掘可能な石と原木を用意し、空の所持品でRuntimeを開始します。目標や資材の付与は行いません。モデル呼び出しは失敗にし、作業完了、サーバー側からの建築9か所と木のツルハシの確認、終了処理を検査します。原木・石の供給不足、自然生成地形の成功率、長期連続稼働、有料モデルの品質はこの試験の対象外です。

## 標準の観戦録画

Paper 1.21.11 の隔離試験では `COMPANION_SMOKE_RECORD=1` を追加できます。テスト専用の観戦クライアントを一時サーバーに接続します。通常プレイには接続しません。

```bash
COMPANION_SMOKE_RECORD=1 npm run test:e2e
# Observation 行に出た session.ndjson を指定する
bash scripts/render-observation.sh test-results/observation-XXXXXX/session.ndjson test-results/play.mp4
```

- 観戦側で約50ミリ秒ごとに位置、向き、落下アイテムを取得し、試験場のブロック変更と腕振りを追記します。体力、呼吸、所持数、手と頭の装備、画面の開閉はBot側の近距離観測を約250ミリ秒ごとに参照します。短い開閉は見えない場合があります。呼吸の未受信は不明と表示します。
- 描画にはmacOSのMetal、Swift、SceneKitとFFmpegのlibx264を使います。映像は独自の形状で観測値を再現した無音の3D映像です。カメラ、歩行、腕の動き、装備や水面の外見は模式表現です。公式クライアント画面や操作UIの録画ではありません。入力に `-` を指定すると同じ形式の逐次入力も描画できます。
- 観戦の欠落、1秒を超える記録の空白、後始末の失敗は不完全として扱います。映像から成否を推測せず、同じ実行のサーバー側の読み戻しと照合します。観戦者による差を調べる場合は録画なしでも試します。
- 観戦記録と動画はローカルの `test-results/` で扱います。接続先、名前、会話、NBT、認証情報、サーバーログを記録へ含めず、記録や映像をGitやCIへ添付しません。

## 水中の隔離試験

上のPaper 1.21.11の入力を設定し、次のいずれかを実行します。個別シナリオは難易度イージーです。外部推論は呼ばず、機械的な行動と停止の検証に限定します。

| コマンド                                          | サーバーとBotで照合する結果                                       |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| `COMPANION_SMOKE_SCENARIO=tank npm run test:e2e`  | 深さ3の閉じた水槽で潜水後に呼吸を保ち、停止すると入力が解除される |
| `COMPANION_SMOKE_SCENARIO=shore npm run test:e2e` | 深さ3から段差を越え、岸で乾いた状態を保ち、停止後も移動しない     |
| `COMPANION_SMOKE_SCENARIO=edge npm run test:e2e`  | 低酸素に陥る前の浅瀬でも通常の前進とジャンプで岸に着地する        |

水槽と池では開始時の潜水を確認し、35秒間の呼吸と体力、最後の12秒間の位置と水中判定を検査します。停止検査はその後に行います。映像ではこの区間に停止表示が出ます。終了時に水槽の底へ沈むのは停止を優先した結果です。
