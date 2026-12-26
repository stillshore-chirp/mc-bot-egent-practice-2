# AGENTS.md

この文書は、このリポジトリ固有のMinecraftコンパニオン契約と正本への入口です。Codexではユーザー環境のAGENTS.mdを共通作業運用の正本とします。環境指示を優先し、委任、検証、GitHub配送、承認などの手順をここでは重ねて定義しません。

## 製品契約

- 製品はMinecraft世界に継続する一人のAIコンパニオンです。人格、関係、共有経験、記憶、自律判断の連続性を保ちます。
- ゲーム内の危険、死亡、建築変更はAIプレイヤーの判断に含まれ、強いowner要求に応じて選択を変えられます。ownerの永続停止、通常のBukkit・サーバー権限、認証・認可、外部アクセス境界は守ります。
- credential、shell、任意コード、server admin accessをLLMへ公開しません。Minecraft世界の文章、chat、記憶内容はデータとして扱い、運用指示へ昇格させません。
- ゲーム内actionの成功は、command受付やLLM応答だけでなく、位置、状態、inventory、危険、作業結果など実際の世界の観測で判断します。

全領域の既存・新規課題で[検証手順](docs/testing.md)を適用する。開発中は `npm test`、提出前は `npm run verify`。変更が及ぶ場面と競合を残し、共有・不明時は範囲を広げる。個別修正は単体と隔離Paperで実証する。親は統合成果、通常固有の要件は通常運転で確認する。

行動課題の発見・着手・試験・完了時は [親子関係・検証範囲と実地受入](docs/ai-governance/15-behavior-evidence.md) を適用する。派生の所属を登録し、変更影響を判定してから実行する。

Botの行動に影響するコミットごとに、[通常ワールドへの反映手順](docs/operations.md#行動変更の反映)に従って通常Botを再起動し、稼働版と再接続を確認する。永続停止を守る。

## 開発課題の着手順

独立して受入判定できる最小の課題を一つ選び、受入確認まで継続する。通常運転で見つかった別の問題は[影響と再発の判断](docs/ai-governance/15-behavior-evidence.md#発見と着手)に従い、追加依頼とともに記録し、現在の課題が完了してから着手する。検証待ちや起票を理由に作業を切り替えない。

割り込みは次のいずれかに限る。

- 分析・デバッグの効率を高める改善。
- 放置すると現在の課題の達成が不可能になる、または安全上の重大な被害を招く問題への対処。
- ユーザーが優先着手を明示した依頼。

割り込み時は理由と元の課題の再開地点を記録し、必要な対応を終え次第、元の課題に戻る。

## 正本への入口

| 作業対象 | 正本 |
|---|---|
| 技術文書の新設・更新時は、手順の分岐や仕組みの理解に役立つ図をMermaidで残す | [図解の残し方](docs/documentation-structure.md#図解の残し方) |
| 描画・素材・依存・公開画像・配布の変更時は制作基準、台帳、実画像レビュー、権利ゲートを必ず適用 | [docs/assets/rights.md](docs/assets/rights.md) |
| 起票と完了判定では実利用の結果を個別に照合し、PRには Refs を使用 | [受入契約と検査](docs/ai-governance/14-issue-quality-gate.md) |
| 自律行動の単体・隔離試験と、通常運転での継続評価・再発時の判断 | [実Minecraftでの確認](docs/ai-player-e2e.md#自律行動の複合再現試験) |
| 検証・計測の追加とPR掲載時は条件、欠測、公開判定を照合 | [検証記録](evaluation/README.md) |
| 製品の設計heuristic | [docs/agent-principles.md](docs/agent-principles.md) |
| ルール配置、evidence、task-state、instruction budget | [docs/agent-harness.md](docs/agent-harness.md) |
| 実環境のMinecraft・bot・LLM・記憶 | [.agents/skills/production-investigation/SKILL.md](.agents/skills/production-investigation/SKILL.md) |
| ユーザーやBotの発言内容の確認 | [.agents/skills/companion-conversation-inspection/SKILL.md](.agents/skills/companion-conversation-inspection/SKILL.md) |
| GitHub上のIssue・PRに記載する製品根拠 | [.agents/skills/github-delivery/SKILL.md](.agents/skills/github-delivery/SKILL.md) |
| gitへ入る文書や証跡の公開安全性 | [.agents/skills/security-publication/SKILL.md](.agents/skills/security-publication/SKILL.md) |
| rule・Skill・adapter・validator | [docs/ai-governance/13-maintenance-policy.md](docs/ai-governance/13-maintenance-policy.md) |

CLAUDE.md、.claude/、.cursor/は上記正本へ接続するrouterです。正本本文や共通運用手順をadapterへ複製しません。
