# mc-bot-egent-practice-2

> **Minecraftの非公式ツールです。Mojang・Microsoftの承認や提携はありません。** 制作・運営責任は mc-bot-egent-practice-2 プロジェクトにあります。
>
> NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

Minecraft Java Edition の世界で暮らし続ける、一人の日本語AIコンパニオンです。人格、ownerとの関係、共有経験、目標、記憶をSQLiteへ保存し、Minecraft上の状態を観測して次の判断を行います。

## ブラウザで見守る、指示する

Minecraftを開かずに、Botが今どこで何をしているかを確認できます。下の例では、北の林を目指す途中で経路探索に2回失敗しています。右側に目標と直前の結果、主映像の下に俯瞰・一人称・水平速度が並びます。グラフの印を選ぶと、その頃の動きを再現できます。

![架空の観測値を使った観戦例。移動を試行中だが水平速度はゼロ。失敗した時刻に印がある](docs/observation-examples/control-deck.png)

見出しをドラッグすると、たとえば俯瞰を主画面に入れ替えられます。境界で幅、右下で高さを変更します。**•••** からも入れ替えと寸法の調整ができます。[配置の保存と復元](docs/dashboard.md#パネルの幅と配置) ・ [以前の施工記録](docs/observation-examples/control-activity.png)

| 通常表示                                                                               | 葉を隠し、建材を半透明にした表示                                                                     |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| ![木の門、階段、柵を立体表示した作業場所](docs/observation-examples/control-solid.png) | ![同じ視点で木の幹とBotを残し、門の奥や階段の下を確認](docs/observation-examples/control-layers.png) |

**透過** から、視界を遮るものだけを分類ごとに切り替えられます。操作を有効にすると、3D上で地点を選んで作業を指示できます。[起動と操作のガイド](docs/dashboard.md) · [施工前の画面](docs/observation-examples/control-before.png) · [施工後の画面](docs/observation-examples/control-after.png)

冒頭の観戦は合成データです。透過と施工の画像は隔離ワールドでの動作試験です。相談への応答はテスト用に固定し、施工結果はサーバー上で確認しています。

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

- [アーキテクチャ](docs/architecture.md)
- [自律判断と停止](docs/autonomous-player.md)
- [人格・記憶・再起動](docs/memory.md)
- [PlayerBodyの操作と結果](docs/player-body.md)
- [管理画面](docs/dashboard.md)
- [運用](docs/operations.md)
- [テストと実環境評価](docs/testing.md)
- [Minecraft接続版の記録](docs/minecraft-26-3.md)
