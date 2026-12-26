---
name: companion-conversation-inspection
description: "ダッシュボードの相談・メモとMinecraft内の発言を調査し、保存、返信、配信を区別する。"
---

# 会話の確認

対象の話者・期間と、保存、返信内容、ゲーム内配信のどれを確認するかを決める。
起動ディレクトリ基準の DATABASE_PATH と対象ワールドを照合し、確定できなければ止める。
現在の設定だけで過去の話者やサーバーを特定しない。

## 保存先を同時に調べる

リポジトリ直下で、確認済みの絶対パスと時差付きの開始（含む）・終了（含まない）を指定する。

```sh
python3 scripts/conversation_monitor.py "$DB" "$SINCE" "$UNTIL"
```

[読取専用の集計](../../../scripts/conversation_monitor.py)は同じSQLiteスナップショットで両方を読む。
終了値2は引数・DB・一部の保存先の読取失敗。読めた側だけを報告し、unavailable を0件にしない。
ok の counts は保持中の該当行。hasEarlier / hasLater は期間外の行の有無で、期間内の完全性は保証しない。

| 調べる対象 | 保存先と読み方 |
|---|---|
| ダッシュボード | [制御室](../../../src/control/room.ts)の companion_room（id=1）の payload.messages。at はミリ秒。dashboard の owner と bot を照合。note はメモ、system は通知。経路省略は unspecified として分離する。 |
| ゲーム内 | [journal](../../../src/player/store.ts)の message を保存時刻 recorded_at（UTC）で調べる。owner / companion が対象。[ゲーム内依頼](../../../src/player/runtime.ts)は room の game にも残り得る。二つの件数を足さない。 |

## 結論を出す前に

- 内容の照合は期間を絞り、ローカルで inspect の matches に本文の判定関数を渡す。本文や検索語を引数・出力に残さない。
- 返信の調査は room の thread と起点の id、job と依頼状態をローカルで照合する。同数でも応答成立とは限らない。起点が期間外・削除済みの場合は区別する。
- room は400件を超えると解決済み等から整理し、journal は種類別に古い行を削る。停止中・他プレイヤー・重複等の未記録や切り詰めもある。0件でも発言なしと断定しない。
- ゲーム内の到達確認や記録不足の場合だけ、同一サーバー・時差・話者を確認してログを限定照合する。送信呼出、サーバー受信、画面表示は別の証拠。ダッシュボードの相談をゲームログで否定しない。

[実環境の観測](../production-investigation/SKILL.md)と[公開判断](../security-publication/SKILL.md)に従い、原文・識別子・例外本文を外に出さない。
