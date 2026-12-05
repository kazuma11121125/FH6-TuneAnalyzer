"""Loopback integration test of capture, API, WebSocket and all three export formats."""

import argparse
import csv
from concurrent.futures import ThreadPoolExecutor
import json
from contextlib import closing
from pathlib import Path
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import pyarrow.parquet as pq
from websockets.sync.client import connect

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from export_session import export_database
from send_udp import packet


def free_port(kind):
    with socket.socket(socket.AF_INET, kind) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def run(binary, seconds, rate):
    http, udp = free_port(socket.SOCK_STREAM), free_port(socket.SOCK_DGRAM)
    origin = f"http://127.0.0.1:{http}"

    def api(path, data=None):
        body = json.dumps(data).encode() if data is not None else None
        with urlopen(Request(origin + path, data=body), timeout=5) as response:
            return json.load(response)

    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder)
        database = path / "test.db"
        config = path / "config.json"
        config.write_text(json.dumps({"httpPort": http, "udpPort": udp, "database": str(database)}))
        with subprocess.Popen([binary, config]) as server:
            try:
                for _ in range(100):
                    try:
                        assert api("/api/sessions") == []
                        break
                    except URLError:
                        if server.poll() is not None:
                            raise
                        time.sleep(0.05)
                else:
                    raise RuntimeError("server startup timeout")
                with connect(f"ws://127.0.0.1:{http}/ws/live", origin=origin) as ws:
                    assert json.loads(ws.recv(3))["health"]["stale"]
                    session = api("/api/start", {"track": "synthetic", "setup": {"heightFront": "105"}})["id"]
                    count = int(seconds * rate)
                    def send_packets():
                        baseline = time.monotonic()
                        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sender:
                            for i in range(count):
                                elapsed = i / rate
                                tick = ((2**32 - 200) + round(elapsed * 1000)) % 2**32
                                delay = baseline + elapsed - time.monotonic()
                                if delay > 0:
                                    time.sleep(delay)
                                sender.sendto(packet(elapsed, tick), ("127.0.0.1", udp))
                            sender.sendto(b"wrong", ("127.0.0.1", udp))
                            sender.sendto(b"", ("127.0.0.1", udp))

                    with ThreadPoolExecutor(max_workers=1) as workers:
                        sender = workers.submit(send_packets)
                        cutoff = time.monotonic() + seconds + 5
                        while True:
                            if sender.done():
                                sender.result()
                            state = json.loads(ws.recv(timeout=3))
                            if state["health"]["received"] >= count + 2 and state["health"]["invalid"] == 2:
                                break
                            assert time.monotonic() < cutoff, state
                    assert state["recording"] == session and state["health"]["queueDrops"] == 0, state
                    assert state["health"]["clockResets"] == 0 and state["sample"]["TimestampMS"] < 2**31
                    assert api("/api/stop", {}) == {}
                    summary = api("/api/sessions")[0]
                    assert summary["status"] == "completed" and summary["metadata"]["track"] == "synthetic"
                    after = total = 0
                    while True:
                        page = api(f"/api/session/{session}?after={after}")
                        if not page["samples"]:
                            break
                        assert page["samples"][0]["Sequence"] > after
                        assert page["samples"][0]["ReceivedMS"] > 0
                        total += len(page["samples"])
                        after = page["after"]
                    assert total == count, (total, count)
                    try:
                        api("/api/session/0")
                        raise AssertionError("invalid id accepted")
                    except HTTPError as error:
                        assert error.code == 400
                    with closing(sqlite3.connect(database)) as db:
                        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
                        assert db.execute("SELECT COUNT(*) FROM packets").fetchone()[0] == count + 2
                    for kind in ("csv", "parquet", "raw"):
                        file = path / f"export.{kind}"
                        export_database(database, session, file, kind)
                        if kind == "csv":
                            with file.open(newline="") as csv_file:
                                assert sum(1 for _ in csv.DictReader(csv_file)) == count
                        elif kind == "parquet":
                            assert pq.read_metadata(file).num_rows == count
                        else:
                            with file.open("rb") as source:
                                lengths = []
                                while header := source.read(12):
                                    _, length = struct.unpack("<QI", header)
                                    assert len(source.read(length)) == length
                                    lengths.append(length)
                                assert lengths == [324] * count + [5, 0]
                    # Leave a recording active, then simulate a process crash.
                    assert api("/api/start", {"name": "interrupted"})["id"] > session
            finally:
                server.kill()
                server.wait(timeout=5)
        with subprocess.Popen([binary, config]) as restarted:
            try:
                for _ in range(100):
                    try:
                        assert api("/api/sessions")[0]["status"] == "interrupted"
                        break
                    except URLError:
                        time.sleep(0.05)
                else:
                    raise AssertionError("restart did not recover the interrupted recording")
            finally:
                restarted.terminate()
                restarted.wait(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=lambda value: Path(value).resolve())
    parser.add_argument("--seconds", type=float, default=2.5)
    parser.add_argument("--hz", type=float, default=1000)
    args = parser.parse_args()
    run(args.binary, args.seconds, args.hz)
