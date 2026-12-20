# 検証実績

> **Minecraftの非公式ツールです。Mojang・Microsoftの承認や提携はありません。** 制作・運営責任は mc-bot-egent-practice-2 プロジェクトにあります。
>
> NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

比較の前提、達成条件、結果の限界を元の資料までたどれる検証を掲載します。[代表例](../../README.md#検証実績) はこの目次から選んでいます。

<!-- evidence -->

- [LLM 呼び出しの最適化](llm-request-optimization.md) ・ 旧実装 #148・同一の模擬操作
- [周辺観測と記憶検索の処理時間](observation-performance.md) ・ 合成データ #211・中央値
- [複雑な地形での往復](terrain-navigation.md) ・ 隔離 Paper・166b8cc7

<!-- /evidence -->

## 掲載までの手順

1. [記録と公開の手順](../../evaluation/README.md) に沿って、対象版・条件・単位・分母が確認でき、成功と副作用を説明できる記録を選びます。比較元がない場合は到達範囲だけを示します。再試験を旧記録の訂正にしてはいけません。
2. [共通様式](template.md) を複製し、英小文字とハイフンのファイル名を付けます。タイトルを [掲載設定](catalog.json) の `articles` に登録します。新しいベンチマークなら、たとえば `{"slug":"observation-repeat","title":"通常観測の再測定","benchmark":{"series":1,"subject":"observation"}}` と指定します。既存の公開結果を使って試せます。
3. 異なる種類の過去資料は [生成処理](../../scripts/evaluation-articles.ts) に専用の変換を追加します。台帳の `get` で訂正後の行を取得し、試験版・環境・手順・単位・分母を検査します。集計方法と必要な図表、異常系の試験も加えます。掲載値を設定や手書き部分に転記しないでください。
4. 目次には登録した全件を表示します。冒頭で紹介する場合に限り、`featured` にファイル名の拡張子を除いた名前を希望順に加えます。計測、公開候補の作成、記事への採用はそれぞれ独立しています。
5. 下のコマンドを実行し、差分と GitHub での表示を確認します。外部出典を開いて原文の節・版・試行数を照合し、[公開基準](../security-publication-checklist.md) と [素材の権利確認](../assets/rights.md) を適用します。レポートは公開用 JSON とリポジトリ内の資料だけで生成します。

```sh
npm run eval:validate
npm run eval:reports
npm run eval:reports:check
```

## 訂正と再試験

過去の誤記は旧行を残し、訂正した行の `supersedes` で訂正対象を指定します。実行し直した測定は `retestOf` で関連付けます。公開済みの新形式の集計を差し替える場合は、新たな系列を公開し、旧系列と訂正理由を PR に記録して設定の参照先を変更します。手順・分母が変わった場合は説明と検査も見直します。

生成で更新するのは evidence の開始・終了コメントの間だけです。検査は書き込まず、掲載漏れ、生成部分のずれ、リンク切れを報告します。訂正により解釈まで変わる場合は手書きの考察とタイトルもレビューしてください。
