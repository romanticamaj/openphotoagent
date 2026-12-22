"""Photos of people for the 「找一個人」 journeys (FACE-UI-039..041): real files the worker scans and reads, with
the fake face backend deciding who is in them.

A photo given to 「找一個人」 reaches the worker as bytes without a name, by design (FACE-FIND-002). The fake knows
faces by file name, so this one recognises its own files by their decoded pixels; the product passes nothing more."""

from __future__ import annotations

import hashlib
import math
from pathlib import Path
from typing import Any

from opagent_inference.fake_faces import FaceSpec, FakeFaceBackend, _gauss, _unit

LEFT, RIGHT = (0.12, 0.25, 0.22, 0.4), (0.62, 0.25, 0.22, 0.4)
LATER = 3  # person 1 at another age: nothing like the photos of person 1 (cosine about 0.1)
BRIDGE = 13  # one small face between the two ages: about 0.5 to each, so 「可能」 and never 「確定」 (ADR-0036)
ANGLE = 21  # person 1 from an unusual angle: close to two of their photos, only 「可能」 for the others

LIBRARY: dict[str, list[FaceSpec]] = {
    **{f"one_{i}.jpg": [FaceSpec(person=1)] for i in range(5)},
    "both.jpg": [FaceSpec(person=1, bbox=LEFT), FaceSpec(person=2, bbox=RIGHT)],
    **{f"two_{i}.jpg": [FaceSpec(person=2)] for i in range(4)},
    "bridge.jpg": [FaceSpec(person=BRIDGE, min_side=28, fiqa=0.5)],
    **{f"later_{i}.jpg": [FaceSpec(person=LATER)] for i in range(2)},
    "nobody.jpg": [],
}
# enough of each that 「這裡看起來有兩個人」 is worth asking (FACE-MGT-023), some with both in one photo
MANY: dict[str, list[FaceSpec]] = {
    **{f"more_one_{i}.jpg": [FaceSpec(person=1)] for i in range(8)},
    **{f"more_two_{i}.jpg": [FaceSpec(person=2)] for i in range(8)},
    **{f"more_both_{i}.jpg": [FaceSpec(person=1, bbox=LEFT), FaceSpec(person=2, bbox=RIGHT)] for i in range(4)},
}
QUERIES: dict[str, list[FaceSpec]] = {
    "ask_group.jpg": [FaceSpec(person=1, bbox=LEFT), FaceSpec(person=2, bbox=RIGHT)],
    "ask_one.jpg": [FaceSpec(person=1)],
    "ask_angle.jpg": [FaceSpec(person=ANGLE)],
    "ask_two.jpg": [FaceSpec(person=2)],
    "ask_later.jpg": [FaceSpec(person=LATER)],
    "ask_landscape.jpg": [],
    "ask_far.jpg": [FaceSpec(person=1, min_side=12), FaceSpec(person=2, min_side=14)],
}


def _pixels(image: Any) -> str:
    return hashlib.sha256(image.convert("RGB").tobytes()).hexdigest()


class ByContent(FakeFaceBackend):
    def __init__(self) -> None:
        super().__init__(plan={**LIBRARY, **MANY, **QUERIES})
        self.names: dict[str, str] = {}

    def sample(self, person: int | None, i: int | str) -> list[float]:
        if person == ANGLE:
            two = [super(ByContent, self).sample(1, f"one_{k}.jpg#0") for k in range(2)]
            return self._near(_unit([a + b for a, b in zip(*two, strict=True)]), 0.62, f"angle-{i}")
        if person != BRIDGE:
            return super().sample(person, i)
        ages = _unit([a + b for a, b in zip(self.base(1), self.base(LATER), strict=True)])
        return self._near(ages, 0.74, f"bridge-{i}")

    @staticmethod
    def _near(v: list[float], cosine: float, seed: str) -> list[float]:
        noise = _unit(_gauss(seed))
        return _unit([cosine * a + math.sqrt(1 - cosine**2) * n for a, n in zip(v, noise, strict=True)])

    def detect(self, rel: str, image: Any = None) -> list[dict[str, Any]]:
        return super().detect(self.names.get(_pixels(image), rel) if image is not None else rel, image)


class Kids(ByContent):
    """The other face model (ADR-0085): its vectors have nothing in common with the first one's, and person 1 is the
    same person at both ages to it."""

    def __init__(self, first: ByContent) -> None:
        super().__init__()
        self.names = first.names

    def sample(self, person: int | None, i: int | str) -> list[float]:
        v = super().sample(1 if person == LATER else person, i)
        return v[7:] + v[:7]


def write(library: Path, queries: Path, backend: ByContent, many: bool = False) -> None:
    """A plain picture for each file, no two alike, with a disc where each face is."""
    from PIL import Image, ImageDraw

    for d, files in ((library, {**LIBRARY, **(MANY if many else {})}), (queries, QUERIES)):
        d.mkdir(parents=True, exist_ok=True)
        for name, faces in files.items():
            tint = hashlib.sha256(name.encode()).digest()
            im = Image.new("RGB", (640, 480), (60 + tint[0] // 2, 60 + tint[1] // 2, 60 + tint[2] // 2))
            draw = ImageDraw.Draw(im)
            draw.rectangle((0, 380, 640, 480), fill=(tint[3], tint[4], tint[5]))
            for f in faces:
                x, y, w, h = f.bbox
                draw.ellipse((x * 640, y * 480, (x + w) * 640, (y + h) * 480), fill=(235, 200, 170))
            im.save(d / name, "JPEG", quality=90)
            with Image.open(d / name) as saved:
                backend.names[_pixels(saved)] = name
    (queries / "broken.jpg").write_bytes(b"this is not a picture")
