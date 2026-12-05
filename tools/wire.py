"""Shared wire schema for the simulator and offline export."""
import math
from pathlib import Path
import re
import struct

FORMATS = {"S32": "i", "U32": "I", "F32": "f", "U16": "H", "U8": "B", "S8": "b"}
SCHEMA = [
    (int(offset), kind, name)
    for offset, kind, name in re.findall(
        r"FIELD\((\d+), (\w+), (\w+)\)",
        (Path(__file__).resolve().parents[1] / "backend/protocol.def").read_text(),
    )
]
PACKET_SIZE = 324


def decode(payload):
    result = {}
    for offset, kind, name in SCHEMA:
        value = struct.unpack_from("<" + FORMATS[kind], payload, offset)[0]
        result[name] = value if kind != "F32" or math.isfinite(value) else None
    return result


def encode(values):
    packet = bytearray(PACKET_SIZE)
    for offset, kind, name in SCHEMA:
        struct.pack_into("<" + FORMATS[kind], packet, offset, values.get(name, 0))
    return packet
