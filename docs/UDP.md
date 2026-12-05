# Forza Horizon 6 UDP Data Out

[Forza Support の公式仕様](https://support.forza.net/hc/en-us/articles/51744149102611-Forza-Horizon-6-Data-Out-Documentation) に記載された固定 324 バイトの UDP パケットを扱う。送信周期は公式仕様上、ゲームのフレームレートと同じ。公式ページは非走行時に送信が止まるとしている。公開実測キャプチャには `IsRaceOn=0` の非走行パケットも含まれていた。これらも録画・エクスポートに保持し、再生と車両解析からは除外する。

表の開始位置は、公式仕様の記載順と各型の幅を 0 バイト目から加算した値。すべての掲載フィールドが 0〜322 バイトを占めるため、受信側では 323 バイト目を解釈せず保存する。公式ページにはエンディアンと末尾バイトの用途の記載がない。実装では整数と IEEE 754 float32 をリトルエンディアンとして読み取る。公開実測キャプチャの 1,977 パケットを UDP で再送し、生バイトの一致、88 フィールドのデコードおよび主要な符号を照合した。すべてのパケットは 324 バイトで、末尾は 0 だった。水たまりの 4 フィールドは公式の型 `S32`、車両グループは `U32` を採用した。公開キャプチャの値域だけでは、これらの型の解釈を識別できない。温度単位も公式仕様には記載がない。FH6 に含まれないタイヤ摩耗やコース ID は補完しない。

S は符号付き、U は符号なし、F は浮動小数点。数値はビット幅。

| オフセット (byte) | 型 | フィールド | 意味・単位 |
| ---: | --- | --- | --- |
| 0 | S32 | `IsRaceOn` | 走行中 1、それ以外 0 |
| 4 | U32 | `TimestampMS` | ms、2³² で周回 |
| 8 | F32 | `EngineMaxRpm` | rpm |
| 12 | F32 | `EngineIdleRpm` | rpm |
| 16 | F32 | `CurrentEngineRpm` | rpm |
| 20 | F32 | `AccelerationX` | 車体座標 X 右、Y 上、Z 前。m/s² と解釈 |
| 24 | F32 | `AccelerationY` | 車体座標 X 右、Y 上、Z 前。m/s² と解釈 |
| 28 | F32 | `AccelerationZ` | 車体座標 X 右、Y 上、Z 前。m/s² と解釈 |
| 32 | F32 | `VelocityX` | 車体座標 X 右、Y 上、Z 前。m/s と解釈 |
| 36 | F32 | `VelocityY` | 車体座標 X 右、Y 上、Z 前。m/s と解釈 |
| 40 | F32 | `VelocityZ` | 車体座標 X 右、Y 上、Z 前。m/s と解釈 |
| 44 | F32 | `AngularVelocityX` | rad/s。X ピッチ、Y ヨー、Z ロール |
| 48 | F32 | `AngularVelocityY` | rad/s。X ピッチ、Y ヨー、Z ロール |
| 52 | F32 | `AngularVelocityZ` | rad/s。X ピッチ、Y ヨー、Z ロール |
| 56 | F32 | `Yaw` | rad |
| 60 | F32 | `Pitch` | rad |
| 64 | F32 | `Roll` | rad |
| 68 | F32 | `NormalizedSuspensionTravelFrontLeft` | 0 が最大伸長、1 が最大圧縮 |
| 72 | F32 | `NormalizedSuspensionTravelFrontRight` | 0 が最大伸長、1 が最大圧縮 |
| 76 | F32 | `NormalizedSuspensionTravelRearLeft` | 0 が最大伸長、1 が最大圧縮 |
| 80 | F32 | `NormalizedSuspensionTravelRearRight` | 0 が最大伸長、1 が最大圧縮 |
| 84 | F32 | `TireSlipRatioFrontLeft` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 88 | F32 | `TireSlipRatioFrontRight` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 92 | F32 | `TireSlipRatioRearLeft` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 96 | F32 | `TireSlipRatioRearRight` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 100 | F32 | `WheelRotationSpeedFrontLeft` | rad/s |
| 104 | F32 | `WheelRotationSpeedFrontRight` | rad/s |
| 108 | F32 | `WheelRotationSpeedRearLeft` | rad/s |
| 112 | F32 | `WheelRotationSpeedRearRight` | rad/s |
| 116 | S32 | `WheelOnRumbleStripFrontLeft` | 0 または 1 |
| 120 | S32 | `WheelOnRumbleStripFrontRight` | 0 または 1 |
| 124 | S32 | `WheelOnRumbleStripRearLeft` | 0 または 1 |
| 128 | S32 | `WheelOnRumbleStripRearRight` | 0 または 1 |
| 132 | S32 | `WheelInPuddleFrontLeft` | 0 または 1 |
| 136 | S32 | `WheelInPuddleFrontRight` | 0 または 1 |
| 140 | S32 | `WheelInPuddleRearLeft` | 0 または 1 |
| 144 | S32 | `WheelInPuddleRearRight` | 0 または 1 |
| 148 | F32 | `SurfaceRumbleFrontLeft` | 無次元 |
| 152 | F32 | `SurfaceRumbleFrontRight` | 無次元 |
| 156 | F32 | `SurfaceRumbleRearLeft` | 無次元 |
| 160 | F32 | `SurfaceRumbleRearRight` | 無次元 |
| 164 | F32 | `TireSlipAngleFrontLeft` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 168 | F32 | `TireSlipAngleFrontRight` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 172 | F32 | `TireSlipAngleRearLeft` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 176 | F32 | `TireSlipAngleRearRight` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 180 | F32 | `TireCombinedSlipFrontLeft` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 184 | F32 | `TireCombinedSlipFrontRight` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 188 | F32 | `TireCombinedSlipRearLeft` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 192 | F32 | `TireCombinedSlipRearRight` | 正規化。絶対値が 1 を超えるとグリップ喪失 |
| 196 | F32 | `SuspensionTravelMetersFrontLeft` | m |
| 200 | F32 | `SuspensionTravelMetersFrontRight` | m |
| 204 | F32 | `SuspensionTravelMetersRearLeft` | m |
| 208 | F32 | `SuspensionTravelMetersRearRight` | m |
| 212 | S32 | `CarOrdinal` | 車種 ID |
| 216 | S32 | `CarClass` | クラス 0–7 |
| 220 | S32 | `CarPerformanceIndex` | 性能指数 100–999 |
| 224 | S32 | `DrivetrainType` | 0 FWD、1 RWD、2 AWD |
| 228 | S32 | `NumCylinders` | 気筒数 |
| 232 | U32 | `CarGroup` | 車両グループ ID |
| 236 | F32 | `SmashableVelDiff` | 衝突による速度変化 m/s |
| 240 | F32 | `SmashableMass` | 衝突した物体の質量 kg |
| 244 | F32 | `PositionX` | ワールド座標 m |
| 248 | F32 | `PositionY` | ワールド座標 m |
| 252 | F32 | `PositionZ` | ワールド座標 m |
| 256 | F32 | `Speed` | m/s |
| 260 | F32 | `Power` | W |
| 264 | F32 | `Torque` | N·m |
| 268 | F32 | `TireTempFrontLeft` | 単位は公式仕様に記載なし |
| 272 | F32 | `TireTempFrontRight` | 単位は公式仕様に記載なし |
| 276 | F32 | `TireTempRearLeft` | 単位は公式仕様に記載なし |
| 280 | F32 | `TireTempRearRight` | 単位は公式仕様に記載なし |
| 284 | F32 | `Boost` | 大気圧基準の PSI |
| 288 | F32 | `Fuel` | 0 空、1 満タン |
| 292 | F32 | `DistanceTraveled` | m |
| 296 | F32 | `BestLap` | 秒、非該当時 0 |
| 300 | F32 | `LastLap` | 秒、非該当時 0 |
| 304 | F32 | `CurrentLap` | 秒、非該当時 0 |
| 308 | F32 | `CurrentRaceTime` | 秒 |
| 312 | U16 | `LapNumber` | 完了ラップ数 |
| 314 | U8 | `RacePosition` | 順位 |
| 315 | U8 | `Accel` | 入力範囲 0〜255 |
| 316 | U8 | `Brake` | 入力範囲 0〜255 |
| 317 | U8 | `Clutch` | 入力範囲 0〜255 |
| 318 | U8 | `HandBrake` | 入力範囲 0〜255 |
| 319 | U8 | `Gear` | 現在ギア。各値の割り当ては公式仕様に記載なし |
| 320 | S8 | `Steer` | −127 左、0 中央、127 右 |
| 321 | S8 | `NormalizedDrivingLine` | −127〜127 |
| 322 | S8 | `NormalizedAIBrakeDifference` | −127〜127 |
| 323 | 1 byte | 末尾バイト | 公式未記載。公開キャプチャでは 0。生データに保持 |

録画時はパケットのサイズにかかわらず可能な限り元バイト列を SQLite に格納する。CSV と Parquet には 324 バイトのサンプルだけを出力する。生バイナリのエクスポートは受信ごとに `received_ms: U64`、`length: U32`、`payload[length]` をリトルエンディアンで連結する。

公開キャプチャと検証記録は第三者のリポジトリにある。データファイルは本リポジトリには含めていない。 [キャプチャ](https://github.com/connorf25/forza-horizon-6-mechanic/blob/6908ce5e85ed6438e6f45f82462c7d2043f05b74/captures/test1.bin) · [実測記録](https://github.com/connorf25/forza-horizon-6-mechanic/blob/6908ce5e85ed6438e6f45f82462c7d2043f05b74/PACKET_FORMAT.md)
