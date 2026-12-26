# ガバナンス文書の役割

この文書は、repository内のrule、Skill、adapter、validator、templateの責務を定義します。共通の変更運用は実行環境の指示に従います。

## 配置と責務

- root AGENTS.mdはMinecraft製品契約と正本への入口を持つ。
- .agents/skills/<name>/SKILL.mdはtask固有の製品観測境界、Issue品質、公開安全性を持つ。
- .claude/と.cursor/は正本へ接続する薄いrouterで、内容を複製しない。
- docs/ai-governance/は製品固有のevidence基準と文書配置を説明する。
- scripts/validate_governance.pyは形式、存在、参照、frontmatter、identity、budget、task-stateのstatic検証を行う。

## 維持する性質

同じ契約の本文を複数の正本へ複製しません。製品挙動の契約とruntimeの実装・観測を対応付け、static validatorでtool discovery、Hook、runtime動作、実環境状態を保証したとは扱いません。

## 調査で得た反例を次の検証に使う

```mermaid
flowchart LR
  A[保存・診断・掲載手順の変更] --> B[既存CIで該当経路を確認]
  B --> C{想定した事実を取り出せるか}
  C -->|いいえ| D[実データを含まない最小の反例で再現]
  E[調査で見落としや誤判定を発見] --> D
  D --> F[読み手・手順・不要な工程を見直す]
  F --> B
  C -->|はい| G[結果と限界を報告]
```

- 保存先の変更時は[製品の書込例](../../tests/unit/control-room.test.ts)と[会話の実行例](../../tests/governance/test_conversation_monitor.py)を照合する。前者は実際の保存関数を使用し、後者はSkill掲載のコマンドを合成DBで実行する。前提が変わったら両者の期待値を独立に確かめる。
- [回答待ち検査](../../tests/unit/question-monitor.test.ts)では、検出すべき異常と警告を出せない反例を対にする。単なる滞留から原因を決めない。
- [参照検査](../../scripts/validate_governance.py)はSkillからの直接リンクに単純な見出しを使う。手順が存在しても中身の正しさは保証しない。調査で誤判定が分かったら、関係する試験にその条件を追加し、使われない指示は削る。別の点検台帳や定期実行は不要。
