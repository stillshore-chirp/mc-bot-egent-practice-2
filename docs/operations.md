# 運用

## 設定と起動

Node.jsは安定版の22.24.0以上（22.x）、24.24.0以上（24.x）、26.15.0以上
（26.x）を使います。既定の選択は `.nvmrc` の24.24.0です。nvmを使う場合は
`nvm install && nvm use` を実行し、`node --version` で対応versionを確認してから
`npm ci` を行います。`.npmrc` のengine-strictがinstall時に非対応versionを拒否し、
起動時guardがBot起動時にも非対応versionを拒否します。
`.env.example` を `.env.local` にコピーし、Minecraft接続、owner、OpenAI API key、
persona、database pathを設定してから起動します。

```bash
npm ci
cp .env.example .env.local
npm run build
npm start
```

開発時は `npm run dev` を使います。`DATABASE_PATH` の親directoryは起動時に作られます。`MINECRAFT_USERNAME` と `OWNER_USERNAME` は異なるidentityにします。API keyと接続情報をGit、URL、ログへ含めません。

`DASHBOARD_ENABLED` は既定で有効です。loopbackの `DASHBOARD_HOST=127.0.0.1` と `DASHBOARD_PORT=4310` で管理画面を開けます。tokenの有無にかかわらずloopback以外へbindできず、reverse proxy経由の公開もサポートしません。`DASHBOARD_AUTH_TOKEN` はloopback画面のBearer認証に任意で使えます。設定時は32文字以上にし、URLやログへ含めません。操作には `DASHBOARD_CONTROL_ENABLED=true` と、トークン認証または `DASHBOARD_LOCAL_ACCESS=true` が必要です。ローカルアクセスは同じ端末の利用者とプログラムを信頼する場合に限り、トークンを設定せず利用します。詳細は [dashboard](dashboard.md) を参照してください。

接続には `CONNECT_TIMEOUT_MS` と `RECONNECT_*` の上限設定が適用されます。`MEMORY_CONTEXT_LIMIT` は各判断に渡す関連記憶の上限です。設定一覧は `.env.example` と [config schema](../src/config/schema.ts) が正本です。

## 依存関係の導入

既定のNode.js 24.24.0では、`npm ci` は `package.json` の `allowScripts` に
許可・拒否の指定がない依存先のインストールスクリプトを検出すると停止します。
更新時は対象の版とスクリプトを確認し、必要なものだけを版指定で許可してください。

Node.js 22付属のnpm 10ではこの制約が効きません。上記の `npm ci` の代わりに
`npm ci --ignore-scripts && npm run postinstall` を実行します。最後のコマンドは
プロジェクト側でMineflayerの版とソースを照合し、リスポーン時の補正処理を適用します。

### 認証ライブラリの更新時

Mineflayerの認証経路では、`@azure/msal-node@2.16.3` と `yggdrasil@1.8.0` に限り、
`overrides` で [修正済みの uuid](https://github.com/advisories/GHSA-w5hq-g745-h8pq) 11.1.1を指定しています。
両方がCommonJSから使う `v4()` を維持するためです。依存元を更新したら `npm ls uuid` と
`npm audit --omit=dev` で解決結果を確認し、依存元が修正版を選べるようになった経路から指定を外します。

## 停止と保存

`Ctrl-C` または `SIGTERM` で通常停止します。Applicationはチャット購読とRuntimeを止め、Minecraft接続を閉じ、最後にSQLite Storeを閉じます。停止ラッチは維持されます。ゲーム内の永続停止はowner chatの停止指示で行います。

## Database保全

Databaseを複製・移行する場合はBotを通常停止してから SQLite Online Backup API など整合性を保つ方法で取得します。稼働中のSQLite本体だけをコピーしません。復元先のcopyで `PRAGMA integrity_check` と停止状態・目標・記憶を確認してから運用へ使います。元Database、persona、worldは上書きせず、copy作業の結果を別保存先へ残します。

操作成功はdashboardやログの状態表示では確定しません。PlayerBodyの実結果とMinecraft側の観測を確認してください。

## 推論の上限

同じSQLiteを使う実行間で、直近1時間と24時間の送信回数を制限します。自律用は `AUTO_REQUESTS_HOUR=6` と `AUTO_REQUESTS_DAY=24`、会話用は `CHAT_REQUESTS_HOUR=40` と `CHAT_REQUESTS_DAY=120` が既定です。各枠は0で停止できます。送信前に消費を確定し、通信失敗・中断・利用量欠測でも返しません。管理画面に残り回数と直近の制限理由が表示されます。

自律判断には原則3分の間隔を設けます。同じ判断内のregistry再照会も1回分消費します。採掘、設置、製作の確認がないまま自律判断を2回消費すると新規の自律推論を保留します。会話と停止は独立です。動的入力はUTF-8で160,000バイト、出力は自律1,200、会話2,048トークンまでです。固定指示とschemaも別途入力に含まれます。モデル単価や外部クライアントの利用量は計算しないため、通貨建ての請求上限ではありません。

## 移動が繰り返されるとき

運転中の SQLite または調査用バックアップを読み取ります。Python 3 の標準ライブラリと JSON 対応 SQLite を使い、Bot やサーバーには接続しません。保存先を変更した場合は `--db` に実際のファイルを指定します。

```sh
python3 scripts/movement_monitor.py --db data/companion.sqlite --minutes 60
python3 scripts/movement_monitor.py --minutes 15 --min-misses 2 --watch 30
python3 scripts/movement_monitor.py --minutes 60 --until 2026-12-21T18:50:23+09:00
```

- 各行は JSON です。期間は開始を含み終了を含みません。出力時刻は UTC です。監視時は直近の時間窓を読み直し、集計に変化があるときだけ出力します。Ctrl+C で終了します。時間窓は1分から7日、監視間隔は10秒以上です。固定終了時刻と監視は併用できません。
- 最初に `coverage` を確認します。`partial` は記録開始前または履歴の削除範囲を含み、`unknown` は保存範囲が確認できない状態です。履歴の保存上限があるため、長時間にわたる比較には早めの採取が必要です。`invalid` は集計できない記録、`unmeasuredMisses` は死亡や位置欠測などで残距離を算出できない未到達数です。空の履歴で健全とは判断できません。
- `byCategory` は修繕の足場、資材探索、その他の移動を集計します。区分は既存の目的文の定型部分による補助分類です。旧版や目的文の変更で他の移動に入る場合があります。`repeatArrivals` は同じ地点への2回目以降の成功数です。巡回や帰宅もあり、再訪だけで停滞とは判定しません。
- `repeated` は同一次元・同一目標座標・同一区分で失敗と到達未確認の合計が指定回数以上のものです。中止と割り込みは別集計です。`relapses` は成功後に再び未到達になった回数、`missesSinceSuccess` は最後の成功以降の未到達数です。座標や原文は出力しません。別の集計の同じ順位が同じ目的地とは限りません。
- 水平残距離と符号付き高低差の中央値はブロック単位です。`above` は水平1以内で目標の2段以上上に止まった未到達数です。多ければ足場の上下のつながりを、水平距離が大きければ経路や敵の接近を調べます。行動の原因や施工結果は別途、判断記録や設置・在庫の観測と照合します。
- `above` の内訳を出発地点と目的地の足元の高低差で分けます。1段以内が `aboveFromLevel`、2段以上が `aboveFromSlope`、出発位置の欠測が `aboveFromUnknown` です。各高度を床関数で整数にして比較します。1段以内の失敗が多い場合、出発時の高さだけで経路確認を省いていないか調べます。途中の地形や失敗原因はこの集計から特定できません。

## 地表探索の到着と保存を調べるとき

通常運転の前に取得した同じワールドの SQLite バックアップを使い、リポジトリのルートで実行します。

```sh
python3 -m scripts.prospect_monitor --before data/before.sqlite --db data/companion.sqlite
```

基準側の最後の操作結果が現行の履歴に残る間に比較します。到着は移動成功、同一の生存期間と次元、足元の整数位置が指定範囲内のときに数えます。失敗や中断と、成功でも範囲外だった件数を分けます。対象は既存の目的文で識別できる地表探索と岩場調査です。文言が変わった場合は分類も点検します。

- arrivals は到着回数、distinct はその地点数、returns は帰宅回数です。資材の取得や装備の達成は別途確認します。
- matched は基準履歴に到着地点を順に加えた末尾18件と現行の保存内容が順序まで一致するかを示します。compared は今回の到着のうち照合できる件数です。0件では新たな到着の実証になりません。押し出された過去の誤保存も検出できないので、18件以内で区切ります。
- 終了コード1は不一致、2は共通の記録が期限切れ、観測不足などの照合不能です。運転中は操作結果の保存と部屋の状態保存がずれることがあるため、次の操作後も不一致が続くか確認します。出力は集計だけです。元のデータベースは公開しません。

## 修繕の実績を調べるとき

通常運転の前に取得した整合性のある SQLite バックアップと、同じワールド・同じ Bot の現在の SQLite を指定します。通常のローカルダッシュボードが 127.0.0.1 のポート 4310 で稼働している間に実行します。認証付き・外部サーバーへの接続は扱いません。

```sh
python3 scripts/repair_monitor.py --before data/before.sqlite --db data/companion.sqlite
```

地上世界について、基準の予定数（before）、現在数（current）、残留数（pending）、新規数（added）、消失数（removed）を材質と位置の組で数えます。消失の内訳は removedResults に出ます。0件の区分は省略します。

- noPlacement は基準後に同じ次元・地点・材質で生命の継続を確認できる設置成功記録がありません。期限切れや他者の施工もあり得ます。
- matched は該当記録があり、調査時の地形も一致しています。matchedMaterials はその材質別件数で、定義外の材質は other に集約します。設置後に第三者が置き直したかどうかは判別できません。
- different は現在の高さや材質が異なります。unobserved は地形が未読込、操作中に表示高度が変化、応答なし、照合時間超過などです。後者があると終了コード1になります。

通信はローカルの地形の読み取りだけです。新たな照会は約10秒で打ち切ります。SQLite の読取を終えてから現地を順次照合するため、同時刻のスナップショットではありません。基準側の最後の操作結果が現在の履歴に同じ番号・時刻・内容で残っていることが必要です。履歴の消去、別の履歴への分岐、DB 読取不能等で比較できない場合は終了コード2です。比較対象が同じワールドであることは別に確認してください。地点や会話を含むデータベースは公開しません。

長時間の試験では途中のバックアップも保持します。開始時と現在の履歴が重ならなくなった場合は、開始時と中間、中間と現在の順に各区間の履歴が重なることを確認します。この場合も材質は照会時のものです。再破損や再登録があるため、区間ごとの消失数をそのまま合算して施工数にしないでください。

### 点検と実行直前の判断を照合する

ダッシュボードの一時記録をローカルで読む際は、`/api/history?at=0&lite=1` の `sample.status.decisions` を参照します。再生では該当時刻のフレームで確認します。

- `stage=preview` は定期点検、`stage=selection` は実行側での選択です。直前の操作に続く選択では点検がない場合があります。どちらも世界への反映を証明しません。`shore=true` は窓の材料となる砂を探す移動候補です。
- 同一時刻でも配列の先頭が新しい判断です。直近6件までのため、時刻だけで重複を消したり、前の判断が残っていないことを点検なしの根拠にしたりしません。古い記録に段階がなければ判別できません。
- 例として採砂なら、点検時の候補、選択時の候補、実際の移動結果、採掘後の所持数を分けて確認します。途中で敵が現れた場合などは見送り理由も確認します。記録の原文や地形は公開しません。
