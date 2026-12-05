# FH6 Tune Analyzer

Forza Horizon 6 Data Out の走行テレメトリを記録し、日本語の Web UI で再生・比較する車両チューニングツール。受信と保存は C++20、分析画面は React・TypeScript・ECharts・Three.js で実装している。

## 起動

### Ubuntu 24.04

Node.js 22 以上と C++20 の開発環境を用意する。

```sh
sudo apt update
sudo apt install g++ cmake libboost-dev nlohmann-json3-dev libsqlite3-dev
./run.sh
```

### Windows 11

Visual Studio 2022 の C++ デスクトップ開発、CMake、Node.js 22 以上、vcpkg を用意する。環境変数 `VCPKG_ROOT` に vcpkg のフォルダーを設定し、PowerShell で実行する。

```powershell
.\run.ps1
```

ブラウザで `http://127.0.0.1:8080` を開く。ゲームの HUD とゲームプレイ設定で Data Out を有効にし、受信機の IPv4 アドレスと UDP ポート `20440` を指定する。同じ PC で動かす場合は `127.0.0.1` を使う。別 PC から受信する場合はホストのファイアウォールで UDP 20440 の受信を許可する。

`config.json` で設定を変更できる。ローカル利用を既定とする。HTTP を別ホストへ公開する場合は接続の認証をリバースプロキシで設定する。

## 使い方

1. 「チューニング設定」で車種、コース、設定名、調整値を入力する。
2. 「録画開始」を押して走行し、「録画停止」を押す。
3. セッション履歴から走行を開き、カーソル・再生・走行位置を同期して分析する。セッション履歴の「設定を再利用」で、次回録画用に設定値を読み込める。
4. ラップ比較で基準と比較のセッションおよびラップを選ぶ。同一セッション内でも比較できる。

ゲームを起動せずに確認する場合は Python 3.10 以上で送信機を動かす。

```sh
python tools/send_udp.py --hz 80 --seconds 45
```

録画データの書き出しでは、`1` をセッション ID に置き換える。CSV は UI のセッションツールバーからも保存できる。

```sh
python tools/export_session.py 1 session.csv
python -m pip install pyarrow
python tools/export_session.py 1 session.parquet
python tools/export_session.py 1 session.raw
```

旧 main の `data/<id>/raw.bin` と `setup.json` は、アプリを一度起動して SQLite を初期化した後、`python tools/import_legacy.py data/<id>` で取り込める。途中で切れた旧ファイルはトランザクションを取り消し、元データを残す。

## ビルドとテスト

```sh
cmake -S . -B build
cmake --build build --parallel 2
ctest --test-dir build --output-on-failure
python -m pip install pyarrow 'websockets>=13,<18'
python tests/integration.py build/fh6
python tests/integration.py build/fh6 --hz 1000 --seconds 60
npm --prefix frontend ci
npm --prefix frontend test
npm --prefix frontend run build
```

Windows ではビルド後の実行ファイルを `build/Release/fh6.exe` に読み替え、CTest に `-C Release` を渡す。

## 保存と検証範囲

受信は SPSC キューに入れる。別スレッドが SQLite WAL トランザクションにまとめて書き込む。WebSocket は約 10 Hz で直近の有効サンプルを配信する。録画中は長さ異常のパケットも生データに含める。キューの上限を超えた場合は件数を表示する。強制終了後はコミット済みのパケットが残り、次の起動で録画状態が中断に変わる。

公開された実ゲームキャプチャ 1,977 パケットを再送して、リトルエンディアンでのデコードと末尾バイトを確認した。手元でのゲーム接続、水たまりの非ゼロ値や温度単位の確認は未実施。Parquet と生バイナリの書き出しは CLI。ブラウザでは解析対象の全サンプルを保持する。長時間走行の保存は固定長バッファを使うが、長時間のブラウザ解析については端末メモリの計測が必要。

- [UDP プロトコル仕様](docs/UDP.md)
- [REST API と WebSocket 仕様](docs/API.md)
- [解析アルゴリズム仕様](docs/ANALYSIS.md)
