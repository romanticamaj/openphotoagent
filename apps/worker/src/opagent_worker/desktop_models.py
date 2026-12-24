"""Desktop admission boundary. Only complete, pinned local files enter the adapter factory."""

from __future__ import annotations

import json
import os
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from opagent_registry.loader import Registry, load_registry

from . import backends, downloads


def _stamp(path: Path) -> tuple[int, ...]:
    s = path.stat()
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


class DesktopModels:
    def __init__(self, root: Path, home: Path):
        self.root = root.resolve()
        self.state: dict[str, dict[str, str]] = {}
        self._checked: dict[Path, tuple[tuple[int, ...], str]] = {}
        self._file = home / "vlm-selection.json"
        self._previous: tuple[str | None, str, str, str | None] | None = None
        self._unconfirmed = False
        self.revision = uuid.uuid4().hex
        self.checking = True
        self.issue: str | None = None
        self.key: str | None = None
        self.mode = "auto"
        try:
            saved = json.loads(self._file.read_text(encoding="utf-8"))
            if not isinstance(saved.get("variant"), str) or saved.get("mode") not in ("cpu", "auto"):
                raise ValueError
            self.key, self.mode = saved["variant"], saved["mode"]
            self._unconfirmed = "pending" in saved
        except FileNotFoundError:
            pass
        except (OSError, ValueError, AttributeError):
            self.key = ""  # unable to read the saved choice: do not guess a different model
            self.issue = "MODEL_VERIFICATION_FAILED"

    def selection(self) -> dict[str, Any]:
        return {"revision": self.revision, "checking": self.checking, "issue": self.issue}

    @contextmanager
    def _preference(self, key: str, mode: str, revision: str | None = None, *, pending: bool = False) -> Iterator[None]:
        # A failed or timed-out registration must never be picked up on the next launch.
        tmp = self._file.with_name(f".vlm-selection-{uuid.uuid4().hex}.tmp")
        try:
            with tmp.open("x", encoding="utf-8") as stream:
                data: dict[str, Any] = {"variant": key, "mode": mode, "revision": revision or self.revision}
                if pending:
                    # A restart before the receipt is acknowledged must still boot the last confirmed choice.
                    data.update(variant=self.key or "", mode=self.mode, pending={"variant": key, "mode": mode})
                json.dump(data, stream)
            yield
            os.replace(tmp, self._file)
        finally:
            tmp.unlink(missing_ok=True)

    def _verified(self, path: Path, repo: str, size: int | None, digest: str | None) -> bool:
        if not size or not digest:
            return False
        try:
            if path.is_symlink():
                blob = downloads._cache_dir(self.root, repo) / "blobs" / digest
                if Path(os.path.abspath(path.parent / os.readlink(path))) != blob:
                    return False
                path = blob
            if path.resolve(strict=True) != path:
                return False  # includes a redirected parent directory, junction or blob
            stamp = _stamp(path)
            if stamp[2] != size:
                return False
            if self._checked.get(path) != (stamp, digest):
                if not downloads.verify_model_file(path, size, digest) or _stamp(path) != stamp:
                    return False
                self._checked[path] = stamp, digest
            return True
        except (ValueError, OSError, RuntimeError):
            return False

    def _scan(self, reg: Registry) -> set[str]:
        state: dict[str, dict[str, str]] = {}
        for m in reg.models.values():
            if m.source != "builtin" or m.status != "valid":
                continue
            for v in m.spec.variants:
                if m.pin_state.get(v.id) != "pinned" or v.trust_remote_code is not False:
                    continue
                files = [
                    (backends.snapshot_path(self.root, f.repo, m.revision(v.id), f.path), f)
                    for f in m.pinned_files(v.id)
                ]
                if not files or not any(
                    (path.is_file() or path.is_symlink()) for path, f in files if f.role not in {"mmproj", "tokenizer"}
                ):
                    continue
                ok = all(self._verified(path, f.repo, f.size, f.sha256) for path, f in files)
                state[f"{m.key}@{v.id}"] = {"verification": "verified" if ok else "corrupt"}
        self.state = state
        return {key for key, info in state.items() if info["verification"] == "verified"}

    def __call__(self) -> backends.LocalBackends:
        try:
            reg = load_registry()
            allowed = self._scan(reg)
            vlms = {k for k in allowed if reg.models[k.partition("@")[0]].spec.kind == "vlm"}
            if self.key is not None:
                allowed -= vlms - {self.key}
                if self.key in reg.variant_keys() and self.key not in vlms:
                    self.state[self.key] = {"verification": "corrupt"}
            ready = backends.load_local(self.root, registry=reg, allowed=allowed, vlm_mode=self.mode)
            if ready.vlm is None:
                if self.key is not None and self.key not in vlms:
                    self.issue = "MODEL_VERIFICATION_FAILED"
                elif ready.problems:
                    self.issue = ready.problems[0]
            else:
                self.issue = "MODEL_SELECTION_STALE" if self._unconfirmed else None
                if self.key is None:
                    self.key = ready.vlm.describe().model_fingerprint.partition(":")[0]
                    try:
                        with self._preference(self.key, self.mode):
                            pass
                    except OSError:
                        self.issue = "MODEL_PREFERENCE_FAILED"
            return ready
        finally:
            self.checking = False

    @contextmanager
    def select(self, key: str, mode: str, request_id: str) -> Iterator[Any]:
        reg = load_registry()
        mid, _, vid = key.partition("@")
        model = reg.models.get(mid)
        if mode not in ("cpu", "auto") or model is None or model.spec.kind != "vlm" or key not in self._scan(reg):
            raise ValueError("MODEL_VERIFICATION_FAILED")
        v = model.spec.variant(vid)
        if v.runtime != "llama.cpp" or (mode == "cpu" and "cpu" not in v.requires.accel_any):
            raise ValueError("MODEL_UNSUPPORTED")
        candidate = backends.load_local(self.root, registry=reg, allowed={key}, vlm_mode=mode).vlm
        if candidate is None:
            raise ValueError("RUNTIME_NOT_INSTALLED")
        previous = self.key, self.mode, self.revision, self.issue
        try:
            with self._preference(key, mode, request_id, pending=True):
                self.key, self.mode, self.revision, self.issue = key, mode, request_id, None
                yield candidate
            self._previous = previous
        except Exception:
            self.key, self.mode, self.revision, self.issue = previous
            candidate.close()
            raise

    def resolve(self, request_id: str, accepted: bool) -> None:
        """Restore the last choice only if this request still owns the preference file."""
        if self.revision != request_id or self._previous is None:
            raise ValueError("MODEL_SELECTION_STALE")
        if not accepted:
            self.key, self.mode, self.revision, self.issue = self._previous
        # Do not overwrite another boot's newly confirmed preference.
        try:
            current = json.loads(self._file.read_text(encoding="utf-8"))
            if current.get("revision") == request_id:
                if self.key is None:
                    self._file.unlink(missing_ok=True)
                else:
                    with self._preference(self.key, self.mode):
                        pass
                self._unconfirmed = False
        except (OSError, ValueError, AttributeError):
            self.issue = "MODEL_PREFERENCE_FAILED"
        self._previous = None

    def report(self, vlm: Any, embedder: Any) -> dict[str, dict[str, str]]:
        state = {k: v.copy() for k, v in self.state.items()}
        for adapter in (vlm, embedder):
            if adapter is None:
                continue
            key = adapter.describe().model_fingerprint.partition(":")[0]
            if state.get(key, {}).get("verification") != "verified":
                continue
            if adapter is vlm:
                state[key]["mode"] = self.mode
            args = getattr(adapter, "extra_args", [])
            providers = getattr(adapter, "providers", [])
            if "--device" in args:
                device = args[args.index("--device") + 1]
                state[key]["device"] = "CPU" if device == "none" else device
            elif providers:
                name = providers[0].removesuffix("ExecutionProvider")
                state[key]["device"] = "DirectML" if name == "Dml" else name
        return state
