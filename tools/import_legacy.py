#!/usr/bin/env python3
"""Import main's legacy data/<id>/raw.bin and setup.json into a new session."""
import argparse
import json
from contextlib import closing
from pathlib import Path
import sqlite3
import struct

from wire import PACKET_SIZE


def import_recording(source, database):
    setup = json.loads((source / "setup.json").read_text(encoding="utf-8"))
    if not isinstance(setup, dict):
        raise ValueError("Expected an object in setup.json")
    metadata = {"name": f"旧セッション {source.name}", "legacySetup": setup}
    for key in ("car", "track", "tune", "drivetrain", "setup"):
        if key in setup:
            metadata[key] = setup[key]
    with (source / "raw.bin").open("rb") as raw, closing(sqlite3.connect(database)) as db, db:
        session = db.execute(
            "INSERT INTO sessions(started_ms,status,metadata) VALUES(?,'imported',?)",
            (int(source.name) if source.name.isdecimal() else 0, json.dumps(metadata, ensure_ascii=False)),
        ).lastrowid
        sequence = 0
        first = last = None
        while header := raw.read(12):
            if len(header) != 12:
                raise ValueError("Truncated raw packet header")
            received, size = struct.unpack("<QI", header)
            if size > 65507:
                raise ValueError("Invalid UDP payload size")
            payload = raw.read(size)
            if len(payload) != size:
                raise ValueError("Truncated raw payload")
            tick = struct.unpack_from("<I", payload, 4)[0] if size == PACKET_SIZE else None
            first = received if first is None else first
            last = received
            sequence += 1
            db.execute("INSERT INTO packets VALUES(?,?,?,?,?)", (session, sequence, received, tick, payload))
        if first is not None:
            db.execute("UPDATE sessions SET started_ms=?,ended_ms=? WHERE id=?", (first, last, session))
    return session


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--database", type=Path, default=Path("data/telemetry.sqlite3"))
    args = parser.parse_args()
    if not args.database.is_file():
        parser.error("Start the new backend once to initialize the database")
    try:
        print(import_recording(args.source, args.database))
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
