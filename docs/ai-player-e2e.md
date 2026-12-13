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

## 通常プレイとの比較

通常プレイでも隔離試験でも、Bot は Mineflayer でサーバーへ接続し、`MineflayerClient.createPlayerBody()` で作った操作系を使います。別のプレイヤーの公式クライアントは観察者です。自律装備や水中復帰では通常の `CompanionRuntime` を使い、外部モデルからの指示を与えません。個別の入力を調べる場面では試験側から直接 `PlayerBody` を操作します。

| 接続経路       | 用意するもの                                  | 個別シナリオの条件                |
| -------------- | --------------------------------------------- | --------------------------------- |
| 直接           | Java 21、Paper 1.21.11                        | Bot 1.21.11、サバイバル、イージー |
| バージョン変換 | Java 25、Paper 26.3、ViaVersion、ViaBackwards | Bot 1.21.11、サバイバル、ノーマル |

共通で `JAVA_HOME`、`COMPANION_SMOKE_SERVER_JAR`、`COMPANION_SMOKE_EULA_FILE` を指定します。変換時は `COMPANION_SMOKE_MOJANG_JAR` に対応する `mojang_26.3.jar`、`COMPANION_SMOKE_VIAVERSION_JAR` と `COMPANION_SMOKE_VIABACKWARDS_JAR` に両プラグインのJARを指定します。`COMPANION_SMOKE_TREEGUARD_JAR` は任意です。信頼できる配布物だけを使用します。変換時はサーバーの版と指定プラグインの有効化を起動記録で確認します。

試験用のアカウントと平地を作り、自然なモブの出現を止めます。普段のワールド、記憶、プラグイン設定を持ち込みません。RCON は試験場の準備とサーバー側の照合に限定し、Bot には渡しません。通常の接続を調べるときは `npm run preflight:local` でサーバーの既定モードと各プレイヤーの保存モードを区別してください。隔離試験だけでは実際の地形、権限、遅延、外部モデルの判断や公式画面の表示までは確認できません。

## 連続プレイ試験

上の接続経路を一つ用意します。各ケースの開始時に新しい一時ワールドと記憶領域を用意し、ケースの途中では同じ接続、Runtime、記憶、所持品を維持します。

```bash
# 4条件を順に実行
COMPANION_SMOKE_SCENARIO=journeys npm run test:e2e
# 1条件だけ実行
COMPANION_SMOKE_SCENARIO=separated npm run test:e2e
```

| 選択値      | 環境と判定                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| `indoor`    | 屋内から出発。被害も反撃もなく作業を進める                                                                  |
| `separated` | 屋内の壁の向こうに敵対Mobを置く。装備の前後に4ブロック以内での存在を確認し、被害や反撃がなく隔壁とMobが残る |
| `encounter` | 原木を手に入れた後に敵対Mobを出す。体力は0.5に設定し、短い接触からの作業復帰を検証する                      |
| `pressure`  | 同じ位置関係で敵対Mobの体力を初期値のままにし、継続的な危険の下での結果を別に記録する                       |

1. 空の所持品で開始し、屋内のチェストからヘルメットを自律的に取得、装備したことを確認します。
2. 試験用の所有者から作業場の建築を一度だけ指示します。試験側から移動、採取、敵への対応、再開を指示しません。屋外への到達をBotとサーバーで、原木の取得をサーバーで確認します。
3. 接触する条件では、敵の近接、被害、Botの対応とサーバーがBotに帰属させた討伐、その後の設置と作業進捗を順に要求します。この判定は現在の反応経路向けです。退避して生き残った場合の適否は別に評価する必要があります。
4. 同じ作業の完了、建築9か所、木のツルハシ、頭の装備とチェストに残したパン7個を確認します。途中の死亡、再出現、切断、作業の置き換え、外部推論の要求は不合格です。

結果は条件ごとに1行のJSONで出力します。`evidence.journey.milestones` は確認順と経過ミリ秒、`failure` は判定できた失敗理由、`evidence.work` は作業の進捗です。`responses` は操作の送信回数で、成功はサーバー側の結果と照合します。建築と道具の照合は作業完了後に行います。未完了時の `blocks: 0` と `pick: false` から実際の残存数や所持を推測できません。

建築が完了しても、途中の遅れを確認してください。`longestProgressGapMs` は装備確認から作業終了までに、採取・加工・設置などの進捗が増えなかった最長の観測間隔です。移動や作業に要した時間も含みます。`stalls` は操作の停滞通知数、`unconfirmed` は失敗や未確認などの操作別件数です。再び進んでもこれらは残ります。

一つでも失敗すると終了コードは非ゼロのままです。後始末に成功したゲーム内の未達は、次の独立した条件も実行します。起動や後始末に失敗したら一括実行を打ち切ります。`COMPANION_SMOKE_FIELDWORK`、`COMPANION_SMOKE_BIRCH`、`COMPANION_SMOKE_RESTART` の有効化とは併用できません。通常の `npm test` は合否判定の回帰試験を含みます。Paperを用いた連続プレイの成否は上の手順で確認します。

## 標準の観戦録画

上記どちらの経路でも、隔離試験に `COMPANION_SMOKE_RECORD=1` を追加できます。テスト専用の観戦クライアントを一時サーバーに接続します。通常プレイには接続しません。

```bash
COMPANION_SMOKE_RECORD=1 npm run test:e2e
# Observation 行に出た session.ndjson を指定する
bash scripts/render-observation.sh test-results/observation-XXXXXX/session.ndjson test-results/play.mp4
# 収録の途中から別の端末で描画を始める場合
bash scripts/render-observation.sh --follow test-results/observation-XXXXXX/session.ndjson test-results/live.mp4
```

- 観戦側で約50ミリ秒ごとに位置、向き、落下アイテムを取得し、試験場のブロック変更と腕振りを追記します。体力、呼吸、所持数、手と頭の装備、画面の開閉はBot側の近距離観測を約250ミリ秒ごとに参照します。短い開閉は見えない場合があります。呼吸の未受信は不明と表示します。
- 描画にはmacOSのMetal、Swift、SceneKitとFFmpegのlibx264を使います。映像は独自の形状で観測値を再現した無音の3D映像です。カメラ、歩行、腕の動き、装備や水面の外見は模式表現です。公式クライアント画面や操作UIの録画ではありません。入力に `-` を指定すると同じ形式の逐次入力も描画できます。
- 観戦の欠落、1秒を超える記録の空白、後始末の失敗は不完全として扱います。映像から成否を推測せず、同じ実行のサーバー側の読み戻しと照合します。観戦者による差を調べる場合は録画なしでも試します。
- 観戦記録と動画はローカルの `test-results/` で扱います。接続先、名前、会話、NBT、認証情報、サーバーログを記録へ含めず、記録や映像をGitやCIへ添付しません。

### 連続プレイの録画

```bash
COMPANION_SMOKE_SCENARIO=journeys COMPANION_SMOKE_RECORD=1 npm run test:e2e
```

各条件の `Observation` 行に出た記録を別々の動画にします。画面の上部に最後に確認した進行段階と被害回数を表示します。視界を確保するため建物の屋根と壁の一部を省略し、敵対Mobの観測位置を赤い印で示します。マーカーは観戦者から見た位置であり、Botの視界とは異なります。

死亡時は直前の観測で映像を停止し、死亡を示す終了画面を付けます。最後の体力や被害回数は死亡直前の値です。再出現後の状態をつないで補間しません。死亡による試験未達と、観戦の欠落による記録の不成立は分けて扱います。`cleanup.recordingClosed` は録画処理の終了確認で、ゲーム内目標の達成は各結果の `status` とサーバー側の照合値で確認します。

## チェストの隔離試験

`COMPANION_SMOKE_SCENARIO=chest npm run test:e2e` を実行します。録画時の「サーバー実測」欄には各段階で最後に読み取った値を表示します。

1. ダイヤモンドのヘルメット1個、パン7個、土4個を入れます。装備の指示を与えずに Runtime を起動し、箱からヘルメットがなくなり、Bot の頭に装着されたことを確認します。
2. 開閉だけを行い、パンが箱に7個、所持品に0個のままか照合します。
3. 試験側から `window_transfer` でパン3個を指定し、閉じた後に箱4個、所持品3個を確認します。時間を置いて再度読み取り、装備も維持され、箱の土4個も変わらないことを確認します。

装備の選択は自律判断です。パンの個数は部分移動を検査するための試験入力で、食料の自動補充は対象外です。

## 水中の隔離試験

上記いずれかの接続経路を設定し、次のいずれかを実行します。外部推論は呼ばず、移動、呼吸と停止の検証に限定します。

| コマンド                                          | サーバーとBotで照合する結果                                       |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| `COMPANION_SMOKE_SCENARIO=tank npm run test:e2e`  | 深さ3の閉じた水槽で潜水後に呼吸を保ち、停止すると入力が解除される |
| `COMPANION_SMOKE_SCENARIO=shore npm run test:e2e` | 深さ3から段差を越え、岸で乾いた状態を保ち、停止後も移動しない     |
| `COMPANION_SMOKE_SCENARIO=edge npm run test:e2e`  | 低酸素に陥る前の浅瀬でも通常の前進とジャンプで岸に着地する        |

水槽と池では開始時の潜水を確認し、35秒間の呼吸と体力、最後の12秒間の位置と水中判定を検査します。停止検査はその後に行います。映像ではこの区間に停止表示が出ます。終了時に水槽の底へ沈むのは停止を優先した結果です。
