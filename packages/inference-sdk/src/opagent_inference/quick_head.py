"""The quick head (ADR-0087): a linear classifier over an embedding model's image vectors, for the 12 built-in classes.

Used only without a VLM, and only to suggest: a person confirms every answer. It was measured on photos from one public
source (docs/research/classifier-eval-openimages-2026-12.md) and is clearly less right on photos from elsewhere.
Trained on CC BY photos: _data/quick-head-attribution.csv, which ships with it.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

import numpy as np

DATA = Path(__file__).parent / "_data"
MAX_BYTES = 1 << 20


@dataclass(frozen=True)
class QuickHead:
    id: str  # <embedding model>@<first 12 of the file's sha256>
    classes: tuple[str, ...]
    weight: Any  # (classes, dim)
    bias: Any

    def probabilities(self, vec: Any) -> dict[str, float]:
        v = np.asarray(vec, dtype=float)
        z = self.weight @ (v / (np.linalg.norm(v) or 1.0)) + self.bias
        e = np.exp(z - z.max())
        return dict(zip(self.classes, (e / e.sum()).tolist(), strict=True))

    def fits(self, dim: int, ids: list[str]) -> bool:
        return self.weight.shape[1] == dim and set(ids) == set(self.classes)


def read_head(path: Path) -> QuickHead:
    """A safetensors file with ``weight`` and ``bias`` (F32). Read by hand: a length, JSON, then plain numbers."""
    raw = path.read_bytes()[: MAX_BYTES + 1]
    try:
        n = int.from_bytes(raw[:8], "little")
        if len(raw) > MAX_BYTES or not 0 < n <= len(raw) - 8:
            raise ValueError("size")
        head = json.loads(raw[8 : 8 + n])
        body, classes = raw[8 + n :], tuple(head["__metadata__"]["classes"].split(","))

        def tensor(name: str) -> Any:
            t = head[name]
            a, b = t["data_offsets"]
            if t["dtype"] != "F32" or not 0 <= a <= b <= len(body):
                raise ValueError(name)
            return np.frombuffer(body[a:b], dtype="<f4").reshape(t["shape"]).astype(float)

        weight, bias = tensor("weight"), tensor("bias")
        if weight.ndim != 2 or weight.shape[0] != len(classes) or bias.shape != (len(classes),):
            raise ValueError("shape")
        if not (np.isfinite(weight).all() and np.isfinite(bias).all()):
            raise ValueError("not finite")
    except (KeyError, TypeError, AttributeError, UnicodeDecodeError, ValueError) as e:
        raise ValueError(f"not a quick head: {path.name} ({e})") from None
    name = path.stem.removeprefix("quick-head-")
    return QuickHead(f"{name}@{hashlib.sha256(raw).hexdigest()[:12]}", classes, weight, bias)


@cache
def load_quick_head(name: str | None) -> QuickHead | None:
    """The head that ships for this embedding model, if one does."""
    if not name or not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", name):
        return None
    path = DATA / f"quick-head-{name}.safetensors"
    return read_head(path) if path.is_file() else None
