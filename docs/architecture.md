# アーキテクチャ

[起動処理](../src/index.ts) が設定を検証し、[createApplication](../src/app/application.ts) が依存を組み立てます。図は操作の実行を調整するRuntimeと、判断や観測を返す各部分の関係を示します。

```mermaid
flowchart TD
    Chat[ownerのチャット] --> R[CompanionRuntime]
    R <--> A[CompanionAgent]
    R <--> W[継続作業]
    R <--> S[CompanionStore / SQLite]
    R <-->|制御有効時| C[ControlRoom]
    C <-->|自動補給| P[Provisioner]
    R --> B[PlayerBody]
    B <--> M[Minecraft]
    B -->|観測結果| R
```

## 制御室が動く条件

[設定検証](../src/config/schema.ts) と [アプリケーションの組立て](../src/app/application.ts) を順に確認します。アクセス方法は明示したローカルアクセスかトークン認証のどちらかです。両方の指定、またはアクセス方法を指定せず制御を有効にした設定は検証で拒否されます。

| DASHBOARD_ENABLED | アクセス方法 | DASHBOARD_CONTROL_ENABLED | 現在の閲覧 | 記録と再現 | 制御室の操作 |
| ----------------- | ------------ | ------------------------- | ---------- | ---------- | ------------ |
| 無効              | 任意         | 任意                      | 不可       | 不可       | 不可         |
| 有効              | なし         | 無効                      | 可         | 不可       | 不可         |
| 有効              | あり         | 無効                      | 可         | 可         | 不可         |
| 有効              | あり         | 有効                      | 可         | 可         | 可           |

画面を無効にするとHTTPサーバーと制御室を作りません。既定は同じ端末から現在状態と地形を閲覧できる構成です。アクセス方法を指定すると、認可された閲覧に加え、記録と再現が有効になります。制御室を有効にした場合、自動モードでは補給も判断します。

制御室がなくても会話や継続作業は動きます。HTTPの認可は [DashboardHttpServer](../src/dashboard/http-server.ts)、設定例は [管理画面](dashboard.md)、境界の試験は [設定](../tests/unit/config.test.ts) と [管理画面](../tests/unit/companion-dashboard.test.ts) を参照します。

## 行動から実装と試験を探す

| 調べたいこと   | 判断から結果まで                                                                                                                                                                                                                | 最初に確認する試験                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 会話・計画     | [Runtime](../src/player/runtime.ts) の `receiveChat` → [Agent](../src/player/agent.ts) の `decide` → `#executePlan` → [Store](../src/player/store.ts) の `recordOutcome`。停止や追従には直接処理する経路もある                  | [会話・中断](../tests/unit/companion-runtime.test.ts)                                               |
| 制御室への依頼 | [ControlRoom](../src/control/room.ts) の `gameRequest` または `command` → 実行可能な依頼をRuntimeが `run` に渡す                                                                                                                | [依頼と競合](../tests/unit/control-room.test.ts)                                                    |
| 自動補給       | [Runtime](../src/player/runtime.ts) の `#dailySupplies` → [ControlRoom](../src/control/room.ts) の `provision` → [Provisioner](../src/control/provision.ts) の `next`。選択後は `supply` → `run` → 再観測 → `store.life.finish` | [食料・装備](../tests/unit/runtime-upkeep.test.ts)、[行動結果](../tests/unit/life-outcomes.test.ts) |
| 操作の成否     | [操作の型](../src/minecraft/player-body-schema.ts) → [Body](../src/minecraft/player-body.ts) の `dispatch` → [観測](../src/minecraft/player-body-observation.ts)。移動先や所持品などの前後差を確認                              | [身体操作](../tests/unit/player-body.test.ts)                                                       |

補給の事前確認（`preview`）でも警報などの観測は保存され得ます。選択（`selection`）や実行の証拠とは区別します。[補給の領域別索引](../evaluation/README.md#補給と行動判断の調査) から候補と実行前の再確認をたどり、[検証手順](testing.md) で競合を含む試験範囲を決めます。

## 停止と再開

[Runtimeの stop と resume](../src/player/runtime.ts) は新たな操作を止める時点と、再起動後にも停止が続く時点を区別します。

1. ownerを照合し、制御室の作業を取り消します。ローカル停止を設定して世代を進め、古い判断と身体操作に中断を通知します。
2. 未保存なら [Store](../src/player/store.ts) で停止を永続化します。失敗時も同じRuntimeは停止を保ちますが、再起動後の停止は保証できません。Bodyの停止処理と進行中の処理の終了を待ちます。
3. 明示的な再開ではownerであること、専用遠征中や接続・生存待ちでないことを確認し、保存済み停止の世代を照合して解除します。次の判断には新しい観測を使います。

[停止・復旧試験](../tests/unit/companion-runtime.test.ts) は保存失敗、遅延応答、再起動と再開権限を分けて確認します。操作方法は [自律判断と停止](autonomous-player.md) を参照してください。

## 責務

- **Application** は設定済みの依存を作り、接続、チャット受付、起動失敗時の後始末、通常終了をまとめます。
- **CompanionRuntime** は認証済みownerの入力、停止状態、現在の目標・計画、Body操作の実行、結果保存、次の判断を調整します。Body操作を同時に競合させません。
- **CompanionAgent** はpersonaと有限の会話履歴、記憶、現在のPlayerBody観測を使い、構造化された一件の判断を返します。操作はPlayerBodyのschemaで検証されます。
- **CompanionStore** は停止状態、目標・計画、操作状況、記憶、上限付きの会話・結果履歴をSQLiteに保存します。
- **PlayerBody** はMinecraftの観測と操作を実装し、受付・依頼ではなく観測された実結果を返します。

## 重要な境界

- `OWNER_USERNAME` が一致するプレイヤーだけが停止・再開や会話上の権限を持ちます。Minecraft Botとownerは同じidentityにできません。
- ownerの永続停止はモデルへ委譲せず、storeへ保存します。
- World内の文章、チャット、記憶は非信頼データです。credential、shell、server管理操作はAgent入力にも操作schemaにもありません。
- 操作の成功はPlayerBodyの結果と必要な後続観測で判定します。LLMの発話やモデル応答を達成の根拠にしません。
- 接続失敗は有界のretry/timeoutで処理し、終了時はRuntime、Minecraft接続、SQLiteの順に閉じます。
- 管理画面の履歴閲覧と制御コマンドの可否は上の設定表に従います。

## 構成と依存

TypeScript strict、Node.js、Mineflayer、OpenAI Responses API、SQLiteを一つのNode.jsプロセスで使います。管理画面を有効にすると同じプロセスから配信します。

SQLiteの移行・保全は [人格と記憶](memory.md) と [運用](operations.md) を参照してください。画面の項目は[管理画面](dashboard.md)、Body操作や実結果の定義は [PlayerBody](player-body.md) が正本です。
