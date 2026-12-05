#!/usr/bin/env python3
"""Stream a recorded session to CSV, Parquet or a portable raw packet file."""
import argparse
import csv
from contextlib import closing
from pathlib import Path
import sqlite3
import struct
import tempfile

from wire import SCHEMA, decode


def export_database(database, session, output, kind):
    output = Path(output)
    with closing(sqlite3.connect(Path(database).resolve().as_uri() + "?mode=ro", uri=True)) as db:
        if db.execute("SELECT 1 FROM sessions WHERE id=?", (session,)).fetchone() is None:
            raise ValueError(f"Unknown session {session}")
        rows = db.execute(
            "SELECT sequence,received_ms,game_ms,payload FROM packets WHERE session_id=? ORDER BY sequence",
            (session,),
        )
        # Use a sibling temporary file so a failed export never replaces a good export.
        with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as temporary:
            destination = Path(temporary.name)
        try:
            write(rows, destination, kind)
            destination.replace(output)
        finally:
            destination.unlink(missing_ok=True)


def write(rows, destination, kind):
    if kind == "raw":
        with destination.open("wb") as output:
            for _, received, _, payload in rows:
                output.write(struct.pack("<QI", received, len(payload)))
                output.write(payload)
        return
    columns = ["Sequence", "ReceivedMS"] + [name for _, _, name in SCHEMA]
    if kind == "csv":
        with destination.open("w", newline="", encoding="utf-8") as output:
            writer = csv.DictWriter(output, fieldnames=columns)
            writer.writeheader()
            for sequence, received, game, payload in rows:
                if game is not None:
                    writer.writerow({"Sequence": sequence, "ReceivedMS": received, **decode(payload)})
        return
    import pyarrow as pa
    import pyarrow.parquet as pq

    types = {"S32": pa.int32(), "U32": pa.uint32(), "F32": pa.float32(),
             "U16": pa.uint16(), "U8": pa.uint8(), "S8": pa.int8()}
    schema = pa.schema([(name, pa.int64()) for name in columns[:2]]
                       + [(name, types[field_type]) for _, field_type, name in SCHEMA])
    with pq.ParquetWriter(destination, schema, compression="zstd") as writer:
        while batch := rows.fetchmany(4096):
            records = [{"Sequence": seq, "ReceivedMS": received, **decode(payload)}
                       for seq, received, game, payload in batch if game is not None]
            if records:
                writer.write_table(pa.Table.from_pylist(records, schema=schema))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session", type=int)
    parser.add_argument("output", type=Path)
    parser.add_argument("--database", type=Path, default=Path("data/telemetry.sqlite3"))
    parser.add_argument("--format", choices=("csv", "parquet", "raw"))
    args = parser.parse_args()
    kind = args.format or args.output.suffix.lstrip(".").lower()
    if kind not in ("csv", "parquet", "raw"):
        parser.error("Use --format csv, parquet or raw")
    try:
        export_database(args.database, args.session, args.output, kind)
    except (OSError, ValueError, sqlite3.Error, ImportError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
