# REST API と WebSocket

既定の HTTP 接続先は `http://127.0.0.1:8080`。JSON の数値に変換できない浮動小数値は `null` とする。エラー本文は `{"error":"詳細"}`。外部オリジンを送るブラウザからの操作には 403 を返す。

| メソッド | パス | 本文・結果 |
| --- | --- | --- |
| POST | `/api/start` | メタデータの JSON オブジェクトを送る。結果は `{"id":1}`。録画中の場合は 400 |
| POST | `/api/stop` | 録画を止め、受付済みキューを処理してから `{}` を返す |
| GET | `/api/sessions` | 新しい順に `id`, `startedMS`, `endedMS`, `status`, `metadata` を含む配列を返す |
| GET | `/api/session/{id}?after={sequence}` | 指定シーケンスより後の有効サンプルを最大 2048 点返す。`after` の既定値は 0。結果は `{"samples":[...],"after":123}`。未知の ID は 404 |
| GET + WebSocket Upgrade | `/ws/live` | ライブ状態の JSON を最大約 10 Hz で購読。クライアントのデータメッセージは使わない |
| GET | `/` | ビルド済み UI |

メタデータ例

```json
{
  "name": "ベースライン",
  "car": "GT クラス車両",
  "track": "テストコース",
  "tune": "基準",
  "drivetrain": "RWD",
  "setup": { "gears": "3.12,2.22,1.70,1.31,1.08,0.87", "heightFront": "102" }
}
```

WebSocket は `sample`、録画中のセッション ID または 0 の `recording`、`storageError`、`health` を持つ。`sample` は未受信時には `null`。REST と同じ 88 フィールドに `Sequence`（プロセス内の受信順序）、`ReceivedMS`（Unix エポックからのホスト受信ミリ秒）を加える。同じ受信サンプルのスナップショットを連続送信する場合があるため、`Sequence` で重複を識別できる。

`health.received`、`invalid`（長さ異常）、`queueDrops`、`socketErrors`、`intervalGaps`（ゲーム時計の周期から推定したギャップ数）、`clockResets` はプロセス開始時からの累積値。`receiveHz` はホスト時間から測った有効パケットの周期平均、`stale` は最後の有効パケットから 1 秒以上経過した場合または未受信時に真。UDP に送信側のシーケンス番号がないため、ネットワーク欠損の厳密な件数は取得できない。

セッション状態は `recording`、`completed`、`interrupted`、`queue_loss`、`storage_error`、`imported`。既存の `/api/live` は WebSocket に置き換わった。`/api/session/{id}` はページ付き JSON を返す。
