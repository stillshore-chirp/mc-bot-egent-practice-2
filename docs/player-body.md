# PlayerBody

`PlayerBody`は、コンパニオンruntimeと接続中のMinecraftプレイヤーの間にある操作・観測境界です。`MineflayerClient.createPlayerBody()`がインスタンスを返し、`observe()`、`execute(operation, signal?)`、`knowledge(query)`、`onEvent(listener)`、`stop()`を提供します。公開契約と実装は[player-body.ts](../src/minecraft/player-body.ts)、操作入力の検証は[player-body-schema.ts](../src/minecraft/player-body-schema.ts)、観測は[player-body-observation.ts](../src/minecraft/player-body-observation.ts)、registry知識は[player-body-knowledge.ts](../src/minecraft/player-body-knowledge.ts)が正本です。

## 対応操作

操作名の正本はschemaにある32種類です。通常の31操作をLLMへ公開し、`follow_owner` は認証済みownerの追従指示専用です。

- 移動・視線: `move_to`、`move_relative`、`look`、`look_sweep`、`control`
- 装備・interaction: `equip`、`use`、`attack`
- ワールド変更: `dig`、`place`、`craft`
- 画面・inventory: `open_window`、`window_click`、`window_transfer`、`window_close`、`consume`、`toss`、`transfer`
- 収集・活動: `collect_item`、`fish`、`sleep`、`wake`、`mount`、`dismount`、`move_vehicle`、`elytra_fly`、`trade`、`enchant`、`anvil`、`write_book`、`update_sign`
- owner指示専用: `follow_owner`

いずれも通常プレイヤーの能力であり、対象の可視性、所持品、protocol対応、Minecraftの物理挙動、server権限に従います。任意command、shell、server管理、credential、権限迂回は公開しません。旧Bot専用の木材・建築・action-ledger制限も適用しません。

## 自律的な装備更新

待機中や所持品の更新後に、観測できた通常防具4部位と戦闘用の剣・斧を固定順位で比較し、より良い所持品があれば装備します。必要な場合は自分で見える胸箱を探して中身を観測し、改善候補を1個ずつ取得して画面を閉じてから装備を確認します。ownerの「装備を探して」「装備を整えて」などの明確な依頼もこの固定処理を開始します。未知の順位、耐久不明、特殊名、エンチャント付き装備は交換せず、採掘などの作業道具を手に持っている場合は剣・斧へ持ち替えません。確認できた変更だけを報告し、食料や汎用在庫は補充しません。

## 水中の移動と停止

稼働中のRuntimeはサバイバルで本人の呼吸が5/20以下になり、実際に水中にいる場合に浮上入力を開始します。既存の被害時判断を待たずに移動や回収を中断でき、呼吸回復だけでは浮上入力を終了しません。水面では速度と高さに合わせて浮力を調整します。新たな移動を受ける場合は呼吸が16/20以上に戻った段階で操作を渡します。

水平移動は最大160ティックです。受信済みの地形から四方向8ブロック以内で水面に接する足場と頭上の空間を確認します。掘削や設置は行いません。未知の地形、天井のある水路、激しい流れ、遠い岸への到達は保証しません。停止、終了、死亡、切断時には自動入力を解除します。水中で停止を指示した場合は再び沈むことがあります。

Paper 1.21.11で岸のブロックに接するときの位置補正に対応するため、同版で標準の衝突半幅だけを単精度相当の値に合わせます。

## チェストと所持品の移動

`window_transfer` は移動元の個数とカーソルの空きを確かめてから操作します。Mineflayer はクリック結果を手元で先に予測します。1.21.11 では操作後にサーバーから画面全体の状態を取り直し、途中のクリックに対する応答が先に届く場合に備えて2ティック後にもう一度同期します。同期のために移動操作を繰り返すことはありません。

同じ生存期間、同じ画面で、カーソルが空に戻り、移動元の減少数と移動先の増加数が両方とも指定数に一致した場合に成功とします。同期できない場合や中断時は成功扱いにしません。途中まで移動した可能性があるため、再試行の前に状態を再観測します。単独の `window_click` や開閉の成功は、指定数の移動を証明しません。

## 結果と停止

`execute()`は入力を検証し、実行前の観測を記録して、上限付きの操作を実行します。継続する `follow_owner` は通常のaction timeoutとstall monitorを適用せず、中断まで動的な移動目標と目視を更新します。結果`PlayerOperationResult`にはoperation ID、時刻、実行前後の観測、状態が含まれます。

- `successful`: 観測したワールド状態、または必要な状態変化と一致するserver eventで効果を確認した。
- `failed`: 操作を実行できなかった。一部の既知のinventory・registry上の失敗には安定した`failureReason`が付く。
- `interrupted`: 確認前にcancelされた、またはBotのlife・接続が変化した。
- `unverified`: 要求は処理されたが、利用できる証拠では効果を確認できなかった。

Mineflayerの呼び出しが受理されたことだけでは成功としません。たとえばitem収集は対象一致のpickup eventとinventory増加の両方を確認し、攻撃命中と対象の死亡も別の結果として扱います。`sameLife`がある結果では、操作中にBotのlifeが維持されたかを示します。cancel後もMineflayerの処理が残る場合は`recoveryRequired: true`を返してrecovery eventを発行し、処理が完了するか再接続するまで次の操作を開始しません。

`stop()`は待機中のadmissionと実行中の操作をcancelし、移動などの入力を解除して、開いている画面を閉じます。実行中の操作だけを止める`stopActiveOperation()`もあります。ownerによるruntimeの停止・再開と永続停止ラッチは[自律プレイヤー](autonomous-player.md)を参照してください。

## 観測の範囲

観測はMineflayerが受信した情報と、Bodyが返す64ブロック以内の上限付き可視subsetを表します。blockやentityが含まれないことは、存在しない証拠にはなりません。近くの敵対entityの集計も、clientが受信した範囲内の値であり、world全体の不在を示しません。不明な値は`null`で返します。ownerの座標はowner-position例外を指定した場合だけ含め、通常runtimeはこの指定を有効にします。受信位置と現在の目視を区別し、未受信の遠方座標は取得しません。`knowledge(query)`はversion付きregistryの事実と推論を分けて返し、server内部の一括取得には使えません。

操作対応は、任意のserverやprotocolで成功する保証ではありません。runtimeはBodyの結果と再観測をもとに次の判断を行います。local testはコード契約を確認し、Minecraft内での受け入れは要求した効果を別途観測して判断します。
