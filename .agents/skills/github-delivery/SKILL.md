---
name: github-delivery
description: "Issue・PR・レビューに載せる製品根拠を選び、運用改善、隔離試験、通常ワールドの結果を区別する。"
---

# 製品根拠の選択

[受入基準と検査](../../../docs/ai-governance/14-issue-quality-gate.md)に沿って、報告、仮説、観測と未確認範囲を分ける。PR は Refs で関連付ける。

| 対象 | 読者が検証できる根拠 |
|---|---|
| 調査・開発ツール | 同じ入力の変更前後と、誤判定を防ぐ反例。保存の確認からゲーム内の成功を推定しない。 |
| 隔離試験 | 単体試験、同じ初期条件と競合での修正前後、世界の変化と継続を記す。[実証の範囲](../../../docs/ai-governance/14-issue-quality-gate.md#実証の範囲)を照合し、通常観測は別に示す。 |
| 通常ワールドの行動 | [実環境の観測](../production-investigation/SKILL.md)に基づく目標の前後差と再開後の結果。未達は条件ごとに残す。 |

Botのゲーム内動作を検証した場合は、[掲載手順](../../../docs/ai-player-e2e.md#issueとprへの掲載)に沿い、関連IssueとPRの両方に代表場面と照合結果を載せる。
いずれも[公開判断](../security-publication/SKILL.md)を通す。共通の配送運用は実行環境の指示に従う。
