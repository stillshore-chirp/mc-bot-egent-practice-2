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

| 調べたいこと   | 判断から結果まで                                                                                                                                                                                                                                   | 最初に確認する試験                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 会話・計画     | [Runtime](../src/player/runtime.ts) の `receiveChat` → [Agent](../src/player/agent.ts) の `decide` → `#executePlan` → [Store](../src/player/store.ts) の `recordOutcome`。停止や追従には直接処理する経路もある                                     | [会話・中断](../tests/unit/companion-runtime.test.ts)                                               |
| 制御室への依頼 | [ControlRoom](../src/control/room.ts) の `gameRequest` または `command` → 実行可能な依頼をRuntimeが `run` に渡す                                                                                                                                   | [依頼と競合](../tests/unit/control-room.test.ts)・[分野別](testing.md#制御室の単体試験)             |
| 自動補給       | [Runtime](../src/player/runtime.ts) の `#dailySupplies` → [ControlRoom](../src/control/room.ts) の `provision` → [Provisioner](../src/control/provision.ts) の `next`。選択後は `supply` → `run` → 再観測 → `store.life.finish`                    | [食料・装備](../tests/unit/runtime-upkeep.test.ts)、[行動結果](../tests/unit/life-outcomes.test.ts) |
| 操作の成否     | [操作の型](../src/minecraft/player-body-schema.ts) → [Body](../src/minecraft/player-body.ts) の `dispatch` → [種類別の実行と判定](player-body.md#対応操作) → [観測](../src/minecraft/player-body-observation.ts)。移動先や所持品などの前後差を確認 | [身体操作](../tests/unit/player-body.test.ts)                                                       |

補給の事前確認（`preview`）でも警報などの観測は保存され得ます。選択（`selection`）や実行の証拠とは区別します。[補給の領域別索引](../evaluation/README.md#補給と行動判断の調査) から候補と実行前の再確認をたどり、[検証手順](testing.md) で競合を含む試験範囲を決めます。

### 補給判断の優先順位

[Provisioner.evaluate](../src/control/provision.ts) は下図の順に候補を探す。同じ種類の作業が複数の段階に現れる。例えば空腹時にすぐ摘める実と、後で種から育てる食料では順番が違う。選べた時点で後続の候補探索を打ち切る。関数を組み立てた時点では探索しない。

```mermaid
flowchart TD
    A[停止・次元・操作中の窓と現在の危険を確認] --> B[脱出と進行中の移動]
    B --> C[休息・回復・手近な食料・退避]
    C --> D[伐採や炉の続き・空き確保・露出鉱物]
    D --> E[中継拠点と入出庫・待ち時間の修繕や栽培]
    E --> F[手持ちと予約を照合し材料を調達]
    F --> G[装備・試掘・製錬と帰路の再計画]
    G --> H[見送りの理由と再評価時刻]
```

| 変更したい判断           | 候補を組み立てる場所                                                                                                                                                          | 操作・結果との照合                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 脱出・回復時の寄り道     | [脱出](../src/control/provision-escape.ts)・[回復](../src/control/provision-recovery.ts)・[拾得](../src/control/provision-pickup.ts)                                          | 近くの敵、足場、操作の許可を確認。拾得は持ち物の変化を照合     |
| 食料と畑、木材の調達     | [食料と農作業](../src/control/provision-food.ts)・[伐採](../src/control/provision-timber.ts)                                                                                  | 実や作物の状態と予約済みの数量、伐採中の幹と中断位置を照合     |
| 空き確保・中継拠点・装備 | [収納](../src/control/provision-storage.ts)・[中継](../src/control/provision-workshop.ts)・[装備](../src/control/provision-equipment.ts)                                      | 移動後にもう一度窓を開けるか確認。移送量や製作前後の数を照合   |
| 補修と材料の不足         | [修繕](../src/control/provision-repair.ts)・[材料](../src/control/provision-materials.ts)                                                                                     | 設置場所と足場を再確認し、実際の設置と残件を照合               |
| 採掘と拠点への帰路       | [露出鉱物](../src/control/provision-ore.ts)・[試掘](../src/control/provision-probe.ts)・[炉](../src/control/provision-furnace.ts)・[帰路](../src/control/provision-return.ts) | 道具・次元・保護と岩面を再確認し、到着・投入・回収を分けて記録 |

[共通の入力と一時状態](../src/control/provision-context.ts) を使い、候補がなければ次へ進む。待機を確定する場合は `pause` で理由と次の時刻を設定する。伐採と製錬の帰路での `null` は待機、`undefined` は次の候補へ進む合図。操作の直前と結果の反映は [Provisioner.run](../src/control/provision.ts) で照合する。[競合試験](../tests/unit/control-room-priority.test.ts) は同じ保存状態から事前確認と選択を別々に始める。

### 補給の候補と確定

[候補の型](../src/control/provision-action.ts) は既存のフィールドで通常の作業、試掘、探索・帰路、収納を区別する。候補自体は保存しない。選択してから結果を確かめるまで同じオブジェクトを使い、再開時には [保存状態](../src/control/model.ts) と現在の観測から作り直す。

```mermaid
flowchart TD
    A[現在の世界と保存状態] --> B[候補と警報を評価]
    B --> C{事前確認か}
    C -->|はい| D[観測と警報の変化を保存]
    C -->|いいえ| E[選択と割り込みを記録]
    E --> F{操作直前の条件}
    F -->|停止・条件変化| A
    F -->|有効| G[実行して世界を再観測]
    G --> H[結果と再試行を記録]
    H --> A
```

| 候補と必須の情報                                                                | 事前確認と選択                                               | 操作直前と結果                                           | 中断して再起動したら                                         |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------ |
| 試掘は道具・次元・耐久の下限。掘るときは対象ブロックも必要                      | 道具の準備か掘削を選ぶ。候補だけでは岩面を掘削済みにしない   | 次元、道具、保護、岩面を再確認。実行後に試掘の結果を記録 | 以前の次元の候補を流用せず、現地と探索履歴を照合             |
| [収納](../src/control/storage.ts) は位置と、検査・出庫・入庫のいずれか          | 観測した在庫と予約を照合。選択しただけでは移送量を加算しない | 開いた窓で空きと在庫を再確認し、移送後の差を照合         | 保存した在庫は手掛かりとし、選択だけの移送を完了扱いにしない |
| [探索と帰路](../src/control/prospect.ts) は目標と帰路かどうか。経由地は別に保持 | 帰路に入るときは出入口と再開先を評価                         | 帰路を再確認し、通過・失敗を移動後に記録                 | 保存した目的地から現在の足場と危険を再評価                   |

遠征中の[割り込みと復帰の記録](../src/control/provision-selection.ts) は選択時だけ更新する。新しい種類を追加する場合は遠征の本来の作業かどうかを明示する。鉄の調達経路や炉からの回収など複数の種類にまたがる条件もある。[型と組み合わせ](../tests/unit/provision-action.test.ts) は型検査で、[警報・選択直後の中断と再起動](../tests/unit/control-room-provision-boundaries.test.ts) はSQLiteを開き直して確認する。

### 食事と補給の引き渡し

[食事判断](../src/player/meal-upkeep.ts) は持ち物、体調、危険と探索済みの対象を照合する。[Runtime](../src/player/runtime.ts) は `#dailySupplies` で補給へ渡す条件を確認し、`#runFoodUpkeep` で取得・中断・再観測を順に実行する。[拾得・収納の観測](../src/player/upkeep-observation.ts) は装備と共通。

```mermaid
flowchart TD
    A[補給前に手持ちを確認] --> B{食事の優先度}
    B -->|通常食| C[食事を優先]
    B -->|負傷時の非常食候補| D[補給側でも手近な通常食を探す]
    B -->|その他| E[通常の補給判断]
    D --> F[食事の機会に最新状態を確認]
    E --> F
    F --> G[手持ち・近くの落下物・収納・遠くの落下物の順]
    G --> H{通常食の探索結果}
    H -->|取得| C
    H -->|未探索あり| I[今回の摂食を見送る]
    H -->|尽きた| J[手持ちの非常食を再評価]
    J --> K[停止・危険・許可を照合]
    C --> K
    K --> L[実行後の個数減少と満腹度上昇を照合]
```

満腹度6以下の飢餓と、7以上18未満で回復に食事が必要な負傷は別の条件。負傷時の候補は体力が0より大きく12未満で、水中・炎上などの危険がなく、食事が許可されている場合に限る。上限で探索を中断しただけでは非常食へ進まない。

満腹度が変わると探索済みの落下物と収納を見直す。同じ所持品でも負傷が境界を越えると再評価する。摂食中に被弾して所持数が変わらなければ再試行でき、消費したのに回復を確認できない場合は同じ観測での再消費を抑える。[境界値](../tests/unit/meal-upkeep.test.ts)・[中断と再開](../tests/unit/runtime-meal-interruption.test.ts)・[取得順と危険](../tests/unit/runtime-upkeep.test.ts) で確認する。

## 装備の探索と収納の確認

[装備比較](../src/player/equipment-upkeep.ts) が性能を比べ、[探索](../src/player/equipment-search.ts) が取得元、失敗した候補、確認済みの収納、見回しの再試行時期を管理する。見回しで得た位置はその判断の間だけ使う。実行と中断は [Runtime](../src/player/runtime.ts) が担当する。

```mermaid
flowchart TD
    A[手持ちから装備を選ぶ] --> B{取得先を探す}
    B --> C[落下物の取得後に再評価]
    B --> D[収納を開いた結果を記録]
    D --> E{同じ収納のままか}
    E -->|はい| F[一つ移送し両側の個数を確認]
    F --> G[同じ収納だけ閉じる]
    G --> H[取り出した品と手持ちの候補を照合]
    E -->|いいえ| I[操作を中断]
```

食事と装備は収納の操作を共有する。開いたときの次元、画面番号、種別、スロットの範囲を再観測と照合し、閉じ直す場合も別画面には触れない。実行直前にも身体側で画面とカーソル上の品を確認する。[停止と画面切替の試験](../tests/unit/runtime-gear-interruption.test.ts) で移送回数と最終所持品を比較する。

## 退避と作業への復帰

[退避判断](../src/player/escape-policy.ts) は追跡の継続、見失った敵への警戒、退路の候補と短期履歴を扱う。[現地での防御](../src/player/field-defense.ts) が地形と攻撃の可否を判定する。退路の探索は反撃の結果が出るまで遅らせる。移動中の被弾で判断が入れ替わる場合も、失敗した出口は直近3件まで残す。

```mermaid
flowchart TD
    A[Runtime が現況を観測] --> B{窒息・溶岩などの緊急処置}
    B -->|必要| G[世代と停止を確認して操作]
    B -->|不要| C{追跡や被弾を再評価}
    C -->|危険なし| D[保留作業を現況から再評価]
    C -->|危険あり| E{反撃できるか}
    E -->|はい| G
    E -->|見送り・不成立| F[退路・遮蔽・接触を検討]
    F --> G
    G --> H{同じ世代で継続可能か}
    H -->|はい| A
    H -->|いいえ| I[次の操作を発行しない]
```

[時間と履歴の境界](../tests/unit/escape-policy.test.ts) は身体を起動せず確認できる。[退避中の停止](../tests/unit/runtime-danger-interruption.test.ts) は操作結果の遅延と保存先の再読込を含む。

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
