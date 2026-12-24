"""The real adapters for the models on this machine (03 §2.4, 08 §3). ``--backend fake`` is for tests; this is what the
desktop worker runs. It decides from the files on disk, so a remote worker and a desktop one behave alike, and a model
counts only once every file of its variant has landed. Nothing starts here: adapters load on first use.
"""

from __future__ import annotations

import os
import re
import subprocess
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from opagent_registry.loader import LoadedModel, Registry, load_registry

from .downloads import _cache_dir

LLAMA = "llama-server.exe" if os.name == "nt" else "llama-server"
DEVICE_LINE = re.compile(r"^\s*(\w+\d+): (.+?) \((\d+) MiB", re.M)
INTEGRATED = re.compile(r"Radeon\(TM\) Graphics|Radeon Graphics|UHD|Iris|Intel\(R\) Graphics", re.I)
TEXT_LENGTH = 64  # SigLIP2 was trained with fixed-length, max_length-padded text


@dataclass
class LocalBackends:
    vlm: Any = None
    embedder: Any = None
    faces: Any = None  # what to use until a person chooses; never weights that need their consent
    face_models: dict[str, Any] = field(default_factory=dict)  # every one on this machine, by registry id
    text_embedders: dict[str, Any] = field(default_factory=dict)  # caption text models by registry id (ADR-0014)
    problems: list[str] = field(default_factory=list)


def snapshot_path(root: Path, repo: str, revision: str, path: str) -> Path:
    return _cache_dir(root, repo) / "snapshots" / revision / path


def _files(root: Path, m: LoadedModel, variant: str) -> dict[str, Path] | None:
    """role → path, or None unless every file of the variant is there."""
    out: dict[str, Path] = {}
    for f in m.pinned_files(variant):
        p = snapshot_path(root, f.repo, m.revision(variant), f.path)
        if not p.is_file():
            return None
        out[f.role or f.path] = p
    return out


def _installed(
    root: Path, reg: Registry, kind: str, allowed: set[str] | None
) -> list[tuple[LoadedModel, str, dict[str, Path]]]:
    """Largest first: the recommender only downloads what fits, so the biggest one present is the one chosen."""
    found = []
    for m in reg.models.values():
        if m.status != "valid" or m.spec.kind != kind:
            continue
        for v in m.spec.variants:
            if allowed is not None and f"{m.key}@{v.id}" not in allowed:
                continue
            files = _files(root, m, v.id)
            if files:
                found.append((v.vram_gb.weights if v.vram_gb else 0, m, v.id, files))
    found.sort(key=lambda x: x[0], reverse=True)
    return [(m, vid, files) for _, m, vid, files in found]


def find_llama_server(env: Mapping[str, str], packs_root: Path) -> Path | None:
    """Explicit override, then an installed GPU pack, then the build inside the app (08 §4.1)."""
    override = env.get("OPAGENT_LLAMA_SERVER")
    if override and Path(override).is_file():
        return Path(override)
    if packs_root.is_dir():
        packs = sorted(packs_root.glob(f"llamacpp-*/*/**/{LLAMA}"), key=lambda p: p.stat().st_mtime, reverse=True)
        if packs:
            return packs[0]
    bundled = Path(env.get("OPAGENT_RUNTIME_DIR") or "") / LLAMA
    return bundled if env.get("OPAGENT_RUNTIME_DIR") and bundled.is_file() else None


def pick_device(listing: str) -> str | None:
    """``llama-server --list-devices`` → the device to use. llama.cpp splits a model over every device it sees, and an
    integrated GPU reports all of system RAM as its memory: on the reference machine that cost 3x (27 vs 85 tok/s)."""
    found = [(m[1], m[2], int(m[3])) for m in DEVICE_LINE.finditer(listing)]
    discrete = [d for d in found if not INTEGRATED.search(d[1])]
    best = max(discrete or found, key=lambda d: d[2], default=None)
    return best[0] if best else None


def device_args(exe: Path, env: Mapping[str, str]) -> list[str]:
    if env.get("OPAGENT_LLAMA_CPU"):  # no usable GPU driver, or the person asked for it
        return ["--device", "none"]
    try:
        r = subprocess.run([str(exe), "--list-devices"], capture_output=True, text=True, timeout=30, check=False)
    except (OSError, subprocess.SubprocessError):
        return []
    device = pick_device(r.stdout + r.stderr)
    return ["--device", device] if device else []


def siglip_tokenizer(path: Path, length: int = TEXT_LENGTH) -> Callable[[Sequence[str]], np.ndarray]:
    """Every SigLIP2 text goes through here: class prompts, search queries, vocabulary terms (INF-LOCAL-012/014).

    SigLIP2 was trained on lowercased text, and ``tokenizer.json`` alone does not say so: the model card's
    ``tokenizer_config.json`` has ``do_lower_case: true``, which transformers applies in
    ``models/siglip2/tokenization_siglip2.py`` (``Siglip2Tokenizer``: "Gemma tokenizer + SigLIP2 training default:
    lowercase normalization") by putting ``normalizers.Lowercase()`` in front of the file's own normalizer. That is
    all it does: unlike SigLIP 1's ``canonicalize_text`` it strips no punctuation and collapses no whitespace, so
    neither does this. Padding to 64 on the right is ``Siglip2Processor``'s ``padding="max_length", max_length=64``."""
    from tokenizers import Tokenizer, normalizers

    tok = Tokenizer.from_file(str(path))
    lower = normalizers.Lowercase()
    tok.normalizer = lower if tok.normalizer is None else normalizers.Sequence([lower, tok.normalizer])
    pad = tok.token_to_id("<pad>") or 0
    tok.enable_truncation(max_length=length)
    tok.enable_padding(length=length, pad_id=pad, pad_token="<pad>")  # noqa: S106 - a vocabulary token

    def encode(texts: Sequence[str]) -> np.ndarray:
        return np.array([e.ids for e in tok.encode_batch(list(texts))], dtype=np.int64)

    return encode


def _providers() -> list[str]:
    import onnxruntime as ort

    have = ort.get_available_providers()
    order = ["DmlExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider"]
    return [p for p in order if p in have] or ["CPUExecutionProvider"]


def _fingerprint(m: LoadedModel, variant: str) -> str:
    return m.fingerprint(variant)


def load_local(
    models_root: Path,
    env: Mapping[str, str] | None = None,
    registry: Registry | None = None,
    embed_dim: int | None = None,
    packs_root: Path | None = None,
    *,
    allowed: set[str] | None = None,
    vlm_mode: str = "auto",
) -> LocalBackends:
    env = os.environ if env is None else env
    reg = registry or load_registry()
    out = LocalBackends()
    vlms = _installed(models_root, reg, "vlm", allowed)
    if vlms:
        exe = find_llama_server(env, packs_root or models_root.parent / "packs")
        if exe is None:
            out.problems.append("RUNTIME_NOT_INSTALLED")
        else:
            from opagent_adapters.llamacpp import LlamaCppServerAdapter

            m, variant, files = vlms[0]
            v = m.spec.variant(variant)
            cpu = vlm_mode == "cpu" or bool(env.get("OPAGENT_LLAMA_CPU"))
            # a thinking model spends max_tokens before its JSON unless told not to think (INF-LOCAL-015)
            reasoning = (v.launch or {}).get("reasoning")
            think = ["--reasoning", str(reasoning)] if reasoning in ("on", "off") else []
            out.vlm = LlamaCppServerAdapter(
                [str(exe)],
                str(files["weights"]),
                str(files["mmproj"]) if "mmproj" in files else None,
                parallel=1 if cpu else v.recommended_batch or 2,
                fingerprint=_fingerprint(m, variant),
                has_gpu=not cpu,
                n_gpu_layers=0 if cpu else 99,
                extra_args=[
                    *(["--device", "none", "--no-mmproj-offload", "--no-kv-offload"] if cpu else device_args(exe, env)),
                    *think,
                ],
            )
    embedders = _installed(models_root, reg, "embedding", allowed)
    if embedders:
        from opagent_adapters.ort_embed import OrtEmbedAdapter

        m, variant, files = embedders[0]
        spec = m.spec.embedding
        out.embedder = OrtEmbedAdapter(
            str(files["vision"]),
            str(files["text"]),
            embed_dim or int((spec or {}).get("dim", 1152)),
            providers=_providers(),
            tokenizer=siglip_tokenizer(files["tokenizer"]),
            fingerprint=_fingerprint(m, variant),
            max_batch=m.spec.variant(variant).recommended_batch or 8,
            zero_shot_temperature=(spec or {}).get("zero_shot_temperature"),
            quick_head=(spec or {}).get("quick_head"),
        )
    for m, variant, files in _installed(models_root, reg, "text_embedder", allowed):
        exe = find_llama_server(env, packs_root or models_root.parent / "packs")
        if exe is None or m.spec.id in out.text_embedders:
            continue
        from opagent_adapters.llamacpp_embed import LlamaCppEmbedAdapter

        out.text_embedders[m.spec.id] = LlamaCppEmbedAdapter(
            [str(exe)],
            str(files["weights"]),
            query_prefix=str((m.spec.embedding or {}).get("query_prefix", "")),
            fingerprint=_fingerprint(m, variant),
            has_gpu=True,
            extra_args=device_args(exe, env),
        )
    detectors = _installed(models_root, reg, "face_detector", allowed)
    face_embedders = _installed(models_root, reg, "face_embedder", allowed)
    if detectors and face_embedders:
        from opagent_adapters.ort_face import OrtFaceBackend

        dm, dv, dfiles = detectors[0]
        for em, ev, efiles in face_embedders:  # the largest first; nothing is loaded until it is used
            b = OrtFaceBackend(
                str(dfiles["detector"]),
                str(efiles["embedder"]),
                providers=_providers(),
                fingerprint=f"{_fingerprint(dm, dv)}+{_fingerprint(em, ev)}",
                nobody_cut=(em.spec.embedding or {}).get("nobody_cut"),
            )
            if em in reg.face_choices():
                out.face_models.setdefault(em.key, b)
            if out.faces is None and not em.spec.license.requires_acceptance:
                out.faces = b
    return out
