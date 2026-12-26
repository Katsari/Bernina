#!/usr/bin/env python3
"""The binary container every packed dataset uses.

  bytes 0..3    magic "SERP"
  bytes 4..7    uint32 little-endian header length in bytes
  bytes 8..     header, UTF-8 JSON, zero-padded to a 4-byte boundary
  then          each array's bytes, in header order, little-endian

The header lists every array as {name, dtype, shape, offset, length, scale}; `scale` turns stored
values into metres. Coordinates are int32 decimetres, which compress far better than float32.
"""
from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np

MAGIC = b"SERP"
DM = 0.1  # decimetres, the quantisation step for every coordinate


def quantise(a: np.ndarray) -> np.ndarray:
    return np.rint(np.asarray(a, dtype=np.float64) / DM).astype(np.int32)


def write(path: Path, arrays: dict[str, tuple[np.ndarray, float]], meta: dict) -> Path:
    """Write one container. `arrays` maps name to (array, scale)."""
    header = dict(meta)
    entries = []
    blobs = []
    offset = 0
    for name, (arr, scale) in arrays.items():
        arr = np.ascontiguousarray(arr)
        if arr.dtype.byteorder == ">":
            arr = arr.astype(arr.dtype.newbyteorder("<"))
        blob = arr.tobytes()
        entries.append(
            {
                "name": name,
                "dtype": arr.dtype.name,
                "shape": list(arr.shape),
                "offset": offset,
                "length": len(blob),
                "scale": scale,
            }
        )
        blobs.append(blob)
        offset += len(blob)
    header["arrays"] = entries

    raw = json.dumps(header, separators=(",", ":")).encode()
    pad = (-len(raw)) % 4
    raw += b"\0" * pad

    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(MAGIC)
        fh.write(struct.pack("<I", len(raw)))
        fh.write(raw)
        for blob in blobs:
            fh.write(blob)
    return path


def read(path: Path) -> tuple[dict, dict[str, np.ndarray]]:
    data = Path(path).read_bytes()
    assert data[:4] == MAGIC, f"{path} is not a SERP container"
    hlen = struct.unpack("<I", data[4:8])[0]
    header = json.loads(data[8 : 8 + hlen].rstrip(b"\0"))
    base = 8 + hlen
    arrays = {}
    for e in header["arrays"]:
        buf = data[base + e["offset"] : base + e["offset"] + e["length"]]
        arrays[e["name"]] = np.frombuffer(buf, dtype=e["dtype"]).reshape(e["shape"])
    return header, arrays
