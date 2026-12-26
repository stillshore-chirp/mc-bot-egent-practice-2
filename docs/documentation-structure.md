# 文書の入口

READMEは起動手順と現在の製品構成への入口です。コードと矛盾する過去の設計・手順は現行契約として扱いません。

| 文書 | 内容 |
| --- | --- |
| [README](../README.md) | 目的、起動、設定、検証コマンド |
| [architecture](architecture.md) | Application、Runtime、Agent、Store、PlayerBodyの関係 |
| [autonomous-player](autonomous-player.md) | 会話、自律判断、認証済み停止・再開 |
| [memory](memory.md) | persona、SQLite、記憶、停止状態、履歴 |
| [player-body](player-body.md) | 観測、操作、結果確認、キャンセル |
| [dashboard](dashboard.md) | 統合制御室と認証 |
| [operations](operations.md) | 設定、起動、停止、DB保全 |
| [testing](testing.md) | 現行テストと証拠の境界 |
| [行動課題の開発フロー](ai-governance/15-behavior-evidence.md) | Issueの親子関係、試験範囲の選定、隔離実証と通常運転の継続評価 |
| [ai-player-e2e](ai-player-e2e.md) | 実ゲーム確認の条件と限界 |
| [agent principles](agent-principles.md) | 製品設計の考え方 |
| [agent harness](agent-harness.md) | 正本配置とevidence契約 |

実ゲームや接続版の個別記録は [Minecraft 26.1](minecraft-26-1.md) と [Minecraft 26.3](minecraft-26-3.md) を参照してください。これらの過去記録は、最新コードや外部サービスの現在の到達性を証明しません。

## 図解の残し方

- 文書を新設・更新するときは、読者が判断に迷う箇所を図解する。手順の分岐や合流にはフロー図、処理のやり取りにはシーケンス図、状態の遷移には状態図を使う。条件ごとの差を見比べる場合は表にする。
- 設計・調査・レビューで理解に役立った図は、該当する技術文書の冒頭か節の先頭にMermaidで残す。公開できる用語と架空の例を使い、図の前に何を読み取れるかを一文で示す。本文には判断の理由、例外、実行手順を置く。
- 図の分岐と合流を実装・運用に照らし、描画してラベルの重なりや読みにくい箇所を確認する。READMEにも同じ図を載せる場合は正本にリンクし、変更時は両方のMermaid記法を照合する。
