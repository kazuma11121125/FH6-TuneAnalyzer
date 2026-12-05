#!/usr/bin/env python3
"""Send a repeatable synthetic FH6 drive over UDP."""
import argparse
import math
import socket
import time

from wire import encode


def packet(sample_time, timestamp):
    phase = sample_time * 0.45
    speed = 35 + 14 * math.sin(2 * phase)
    rpm = 2900 + 4200 * ((sample_time / 6) % 1)
    torque = 350 + 60 * math.sin(rpm / 1800)
    values = {
        "TimestampMS": timestamp, "IsRaceOn": 1, "EngineMaxRpm": 7500,
        "EngineIdleRpm": 850, "CurrentEngineRpm": rpm, "Torque": torque,
        "Power": torque * rpm * math.tau / 60,
        "Speed": speed, "PositionX": 90 * math.sin(phase), "PositionY": 3 * math.sin(phase * 2),
        "PositionZ": 70 * math.cos(phase), "VelocityZ": speed, "VelocityX": 1.8 * math.sin(phase),
        "AccelerationX": 8 * math.sin(phase), "AccelerationZ": 8 * math.cos(phase * 2),
        "Gear": 3 + int(sample_time / 6) % 3, "Steer": int(75 * math.sin(phase)),
        "AngularVelocityY": 0.5 * math.sin(phase), "Yaw": phase % math.tau,
        "Accel": int(255 * max(0, math.cos(phase * 2))), "Brake": int(255 * max(0, -math.cos(phase * 2))),
        "CarOrdinal": 42, "CarPerformanceIndex": 800, "DrivetrainType": 1, "NumCylinders": 6,
        "DistanceTraveled": sample_time * 35, "CurrentRaceTime": sample_time,
        "CurrentLap": phase % math.tau / 0.45, "LapNumber": int(phase / math.tau) % 65536,
        "LastLap": math.tau / 0.45 if phase >= math.tau else 0,
    }
    for index, wheel in enumerate(("FrontLeft", "FrontRight", "RearLeft", "RearRight")):
        displacement = 0.05 + 0.02 * math.sin(2 * math.tau * sample_time + index)
        values["SuspensionTravelMeters" + wheel] = displacement
        values["NormalizedSuspensionTravel" + wheel] = displacement / 0.08
        values["TireCombinedSlip" + wheel] = 0.65 + 0.6 * math.sin(phase + index)
        values["TireTemp" + wheel] = 80 + 10 * math.sin(phase + index)
    return encode(values)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=20440)
    parser.add_argument("--hz", type=float, default=60)
    parser.add_argument("--seconds", type=float, default=30)
    parser.add_argument("--timestamp", type=int, default=0)
    parser.add_argument("--invalid-every", type=int, default=0)
    args = parser.parse_args()
    if not (math.isfinite(args.hz) and math.isfinite(args.seconds) and args.hz > 0 and args.seconds > 0):
        parser.error("hz and seconds must be finite and positive")
    start = time.monotonic()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        for i in range(int(args.seconds * args.hz)):
            sample_time = i / args.hz
            time.sleep(max(0, start + sample_time - time.monotonic()))
            payload = packet(sample_time, (args.timestamp + round(sample_time * 1000)) % (2**32))
            if args.invalid_every and (i + 1) % args.invalid_every == 0:
                payload = payload[:-3]
            sock.sendto(payload, (args.host, args.port))


if __name__ == "__main__":
    main()
