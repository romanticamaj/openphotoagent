"""Synthetic clips and a video-capable stand-in for the image encoder (VID-E2E). Never load these in an application.

Video indexing accepts only the local ONNX encoder (ADR-0059), and that check stays as strict as it is. This double
stands exactly where that encoder stands, so it carries its adapter key. It looks at the pixels it is given: a frame
that is mostly blue is a beach, a green one a mountain, a white one snow, a red one a street.
"""

from __future__ import annotations

import io
import os
import shutil
import subprocess
from dataclasses import replace
from pathlib import Path
from typing import Any

from opagent_inference.fake import FakeBackend
from opagent_inference.types import BackendInfo, ImageInput
from PIL import Image

_COLOURS = {"beach": (0, 0, 255), "mountain": (0, 128, 0), "snow": (255, 255, 255), "city": (255, 0, 0)}
MODEL = "e2e-videos"


class FrameEncoder(FakeBackend):
    adapter_key = "onnx"

    def __init__(self) -> None:
        super().__init__(vectors="semantic")

    def describe(self) -> BackendInfo:
        info = super().describe()
        return replace(info, model_fingerprint=f"{MODEL}@{info.model_fingerprint}", task_types=("embed",))

    def image_vector(self, it: ImageInput) -> list[float]:
        with Image.open(io.BytesIO(it.data)) as im:
            seen: Any = im.convert("RGB").resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))
        near = min(_COLOURS, key=lambda g: sum((a - b) ** 2 for a, b in zip(seen, _COLOURS[g], strict=True)))
        return self.semantic_vector([near])


def encoder(registry: Path) -> FrameEncoder:
    """Calibrated in the stack's private registry only: without a threshold the API claims no visual match."""
    (registry / "models" / f"{MODEL}.yaml").write_text(
        f"""schema_version: 1
id: {MODEL}
display_name: Synthetic test clips
family: fake
kind: embedding
capabilities: [embed]
license: {{spdx: NOASSERTION}}
embedding: {{dim: 16, normalize: true, min_cosine: 0.9, min_cosine_alone: 0.95}}
variants: [{{id: fixture, runtime: onnx, files: []}}]
""",
        encoding="utf8",
    )
    return FrameEncoder()


def clip(ffmpeg: str, target: Path, colours: list[str], size: str, *codec: str, seconds: float = 2) -> None:
    """One plain colour after another, ``seconds`` each, with a tone. Every option is ours; nothing is downloaded."""
    target.parent.mkdir(parents=True, exist_ok=True)
    parts = ";".join(f"color=c={c}:s={size}:r=10:d={seconds}[v{i}]" for i, c in enumerate(colours))
    joined = "".join(f"[v{i}]" for i in range(len(colours))) + f"concat=n={len(colours)}:v=1:a=0"
    tone = f"sine=frequency=440:duration={seconds * len(colours)}"
    cmd = [ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i", f"{parts};{joined}", "-f", "lavfi", "-i", tone]
    subprocess.run(
        [*cmd, "-shortest", "-pix_fmt", "yuv420p", *codec, "-y", str(target)],
        stdin=subprocess.DEVNULL,
        timeout=60,
        check=True,
    )
    os.utime(target, ns=(1_700_000_000_000_000_000,) * 2)


def write_clips(root: Path) -> None:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None or shutil.which("ffprobe") is None:
        raise RuntimeError("the video journeys need ffmpeg and ffprobe on PATH (ci.yml installs them)")
    h264, old = ("-c:v", "libx264", "-c:a", "aac"), ("-c:v", "mpeg4", "-c:a", "mp3")
    # The first plays as it is. The second has to be converted, and has the same file name.
    clip(ffmpeg, root / "holiday" / "clip-01.mp4", ["red", "blue", "green"], "640x360", *h264)
    clip(ffmpeg, root / "school" / "clip-01.mp4", ["white", "green", "red"], "640x360", *old)
    clip(ffmpeg, root / "school" / "portrait.mov", ["red"], "360x640", *h264, "-an", seconds=0.8)
    (root / "school" / "broken.mp4").write_bytes(b"not a movie" * 100)
    (root / "school" / "tape.dv").write_bytes(b"a format no index reads")
