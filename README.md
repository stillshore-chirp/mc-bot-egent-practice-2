# mc-bot-egent-practice-2

> **Minecraftの非公式ツールです。Mojang・Microsoftの承認や提携はありません。** 制作・運営責任は mc-bot-egent-practice-2 プロジェクトにあります。
>
> NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

Minecraft Java Edition の世界で暮らし続ける、一人の日本語AIコンパニオンです。人格、ownerとの関係、共有経験、目標、記憶をSQLiteへ保存し、Minecraft上の状態を観測して次の判断を行います。

## ダッシュボード

Minecraftを起動せずに、ブラウザからBotの様子を見たり、作業を頼んだりできます。下の映像では、Botが川沿いを歩き、石の斧でシラカバを切って、落ちた原木を拾います。右側の所持数が0個から1個に変わります。

![川沿いでの伐採。Botがシラカバまで移動し、幹を切って原木を回収する様子と行動経路](docs/observation-examples/route-desk.gif)

[原木を拾う直前の静止画（原寸）](docs/observation-examples/route-desk.png) ・ 隔離した試験ワールドでの[伐採試験](tests/e2e/timber-trial.ts)の観測を再生し、作業表示を各工程に合わせて撮影しました。

### 行動経路と目標

作業場の建築に必要な板材を、壁と屋根、作業台、採掘道具の用途別にたどれます。下の例では木を探し、原木を切り、落ちた原木を拾うたびに、紫の光が通る枝と水色の現在位置が切り替わります。

![作業場の建築から原木の確保までをたどり、探索、伐採、回収の順に実行経路が移る7.5秒のアニメーション](docs/observation-examples/route-live.gif)

「行動経路」の項目を選ぶと、目的と手段をたどれます。右上で拡大や光の一時停止ができます。[静止画で見る](docs/observation-examples/route-after.png) ・ [行動と進み具合の読み方](docs/dashboard.md#行動と進み具合の読み方)

### 透過表示

| 戦略俯瞰の通常表示                                                              | 葉・草花を隠し、建材を半透明にした表示                                                              |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| ![家の屋根と木の葉が見える俯瞰画面](docs/observation-examples/route-normal.png) | ![同じ位置で屋根の向こうに隠れていたヒツジと柱が見える](docs/observation-examples/route-layers.png) |

**透過** で表示を種類ごとに切り替えられます。見出しをドラッグするとパネルが入れ替わります。境界で幅、右下で高さを変更できます。[配置の保存と復元](docs/dashboard.md#パネルの幅と配置) ・ [起動と操作のガイド](docs/dashboard.md)

ここまでの画像とGIFは、合成データを使って実際のダッシュボードで撮影した例です。隔離ワールドでの施工試験も、[施工前](docs/observation-examples/control-before.png)・[施工後](docs/observation-examples/control-after.png)・[操作記録](docs/observation-examples/control-activity.png) で確認できます。

## 検証実績

<!-- evidence -->

| 検証テーマ                   | 主な結果                                                         | 条件・対象版                  | 詳細                                                |
| ---------------------------- | ---------------------------------------------------------------- | ----------------------------- | --------------------------------------------------- |
| LLM 呼び出しの最適化         | 5 → 3 回<br>総文字数 163,399 → 88,994（約45.5%減）               | 旧実装 #148<br>同一の模擬操作 | [読む](docs/evaluation/llm-request-optimization.md) |
| 周辺観測と記憶検索の処理時間 | 通常観測 85.739 → 0.819 ms<br>記憶検索・頻出語 12.578 → 7.100 ms | 合成データ #211<br>中央値     | [読む](docs/evaluation/observation-performance.md)  |
| 複雑な地形での往復           | 58 往復で片道 116/116 本成功<br>中央値 8.70 秒                   | 隔離 Paper・166b8cc7          | [読む](docs/evaluation/terrain-navigation.md)       |

[全レポートと集計手順](docs/evaluation/README.md)　各行は当時の試験結果です。現行版の性能や実際の請求額はこの表から推定できません。

<!-- /evidence -->

## 動作の流れ

```mermaid
flowchart LR
    Chat["ownerのチャット"] --> Runtime["CompanionRuntime"]
    Events["Body観測・結果"] --> Runtime
    Runtime --> Work["継続作業の次の一手"]
    Work --> Runtime
    Runtime --> Agent["CompanionAgent"]
    Agent --> Runtime
    Runtime <--> Store["CompanionStore / SQLite"]
    Runtime --> Body["PlayerBody"]
    Body --> World["Minecraft"]
    World --> Events
```

`CompanionAgent` は会話、継続する目標、最大3件の型付き操作を一つの応答で提案します。`CompanionRuntime` はowner認証、停止、永続状態、実行の順序を管理し、`PlayerBody` は操作を検証してMinecraftの観測結果を返します。モデルの発話や操作受付だけから、ゲーム内の成功を断定しません。

作業場づくり、原木収集、周辺探索は[継続作業](docs/autonomous-player.md)として現地の状態から実行します。空の所持品での初回起動時には、指示なしでも木の伐採・採掘・設置を行う場合があります。自律判断と会話の[推論上限](docs/operations.md)は別々に設定できます。

## 起動

Node.jsは安定版の22.24.0以上（22.x）、24.24.0以上（24.x）、26.15.0以上
（26.x）に対応します。既定の選択は `.nvmrc` の24.24.0です。nvmを使う場合は
`nvm install && nvm use` を実行し、`node --version` で対応versionを確認してから
`npm ci` を行ってください。通常起動ではMinecraft server、別々のBot/owner
identity、OpenAI Responses APIの利用資格、書込み可能なSQLite保存先を使います。
Node.js 22付属のnpm 10を使う場合は、以下の `npm ci` を
`npm ci --ignore-scripts && npm run postinstall` に置き換えてください。
詳しくは[依存関係の導入](docs/operations.md#依存関係の導入)を参照してください。

```bash
npm ci
cp .env.example .env.local
# .env.local に許可された接続情報とAPI keyを入力
npm run build
npm start
```

開発時は `npm run dev` を使います。起動前のloopback・port・ゲームモード確認には、ローカルserverだけを対象にする `npm run preflight:local -- --server-dir <server-dir> --expected-mode survival --expected-difficulty normal` を使えます。この確認はserverやworldへ書き込みません。

| 設定                                                     | 用途・既定値                                                         |
| -------------------------------------------------------- | -------------------------------------------------------------------- |
| `MINECRAFT_HOST`, `MINECRAFT_USERNAME`, `OWNER_USERNAME` | 必須。Botとownerは別のidentity                                       |
| `MINECRAFT_PORT`, `MINECRAFT_AUTH`, `MINECRAFT_VERSION`  | `25565`, `microsoft`, `1.21.11`                                      |
| `OPENAI_API_KEY`, `OPENAI_MODEL`                         | key必須、既定model `gpt-6-luna`                                      |
| `OPENAI_REASONING_EFFORT`                                | 既定 `medium`。`/api/snapshot`に要求値表示。Provider実効値は示さない |
| `DATABASE_PATH`, `PERSONA_PATH`                          | `data/companion.sqlite`, `config/persona.example.json`               |
| `CONNECT_TIMEOUT_MS`, `RECONNECT_*`                      | 接続期限と切断後の再試行                                             |
| `DASHBOARD_ENABLED`, `DASHBOARD_HOST`, `DASHBOARD_PORT`  | ローカル管理画面。既定は `127.0.0.1:4310`                            |
| `DASHBOARD_AUTH_TOKEN`                                   | loopback画面のBearer認証に任意。設定時は32文字以上。URLには含めない  |

値は [.env.example](.env.example) と [設定schema](src/config/schema.ts) に記載しています。実値、会話、記憶、Minecraft worldの情報をGitへ含めないでください。

## 会話と停止

Botは認証済みownerのゲーム内チャットを受け取り、会話しながら目標を立てて行動します。ownerの停止・再開はruntimeが認証し、LLMの判断を待たずに処理します。通常停止は `Ctrl-C` / `SIGTERM` によってruntime、接続、SQLiteを閉じます。

LLMへ渡すのは型付きの状態と必要な会話・記憶だけです。credential、shell、任意コード、server管理権限を渡しません。Minecraft内の看板、チャット、記憶はデータとして扱い、運用指示として実行しません。

## 管理画面

`npm start` でBotを起動し、[統合制御室](http://127.0.0.1:4310/) を開くと、Minecraftクライアントを起動せずに複数の3D視点で観戦できます。既定は閲覧専用です。同じ端末の利用者とプログラムを信頼する環境では、`DASHBOARD_AUTH_TOKEN` を空にして `DASHBOARD_LOCAL_ACCESS=true` にすると入力なしで開けます。ローカルアクセスと従来のトークン認証のどちらでも判断の追跡、グラフ、時系列再現が使えます。さらに `DASHBOARD_CONTROL_ENABLED=true` にすると、[操作ガイド](docs/dashboard.md) に沿って相談、予約、3Dでの指示、直接操縦、建築、停止・再開を行えます。管理画面はloopback bind専用で、tokenの有無にかかわらず外部interfaceへの公開やreverse proxy経由の利用をサポートしません。`DASHBOARD_AUTH_TOKEN`を設定する場合は32文字以上とし、tokenをURLやログへ含めないでください。

## 表示素材と公開条件

[権利・制作・公開基準](docs/assets/rights.md) · [資産台帳と比較結果](docs/assets/review.md) · [権利表示](NOTICE.md)

ゲーム本体やリソースパックは含みません。公開コード・画像の再利用条件と連絡方法の未解決事項は、公開基準を確認してください。

## 検証

`npm run format:check`、`npm run lint`、`npm run typecheck`、`npm test`、`npm run build`、`npm run audit:moderate` を使います。ローカルtest、fake provider、isolated acceptance、実Minecraft / OpenAI評価は別の証拠です。実環境での達成は、PlayerBodyの結果とMinecraft側の観測で確認します。

## 開発者向け

### 行動課題の開発フロー

影響が局所的な変更は、問題が起きた場面と、それに似た厳しい条件で検証します。共通処理や安全性に関わる場合、影響範囲が不明な場合は、一連の生活を通して試験します。どちらの場合も、通常ワールドでBotの行動が改善したかを確かめます。

```mermaid
flowchart TD
    A[行動上の問題を発見] --> B[独立したIssueを作成]
    B --> C[親・発見元・直接阻害を登録]
    C --> D{変更影響を判定}
    D -->|局所| E[該当シーンと類似悪条件]
    D -->|共有・不明・安全性| F[全体複合試験]
    E --> G{有効な証拠があるか}
    G -->|あり| H[証拠を再利用]
    G -->|なし| I[対象試験を実行]
    H --> J[通常ワールドで実証]
    I --> J
    F --> J
    J --> K[個別の受入確認]
    K --> L[親Issueで連続生活を統合検証]
    L --> M[定期回帰と長期計測]
```

試験の選び方、証拠を再利用できる条件、実行コマンドは[行動課題の所属と検証範囲](docs/ai-governance/15-behavior-evidence.md)にまとめています。

### 技術資料

- [アーキテクチャ](docs/architecture.md)
- [自律判断と停止](docs/autonomous-player.md)
- [人格・記憶・再起動](docs/memory.md)
- [PlayerBodyの操作と結果](docs/player-body.md)
- [管理画面](docs/dashboard.md)
- [運用](docs/operations.md)
- [テストと実環境評価](docs/testing.md)
- [Minecraft接続版の記録](docs/minecraft-26-3.md)
