"""Build packages/i18n/errors.{zh-TW,en}.json from the 06 §4.7 error-code catalogue (PF-078).

zh-TW text and both CTAs come from the spec table; English messages are maintained here (translations of the
zh-TW sentences, same {placeholders}). ``--check`` fails when the JSON files are out of date.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = ROOT / "docs" / "06-models-environment-operations.md"
OUT = ROOT / "packages" / "i18n"

EN = {
    "FACE_SCOPE_REQUIRED": "Person filters need face recognition to be on",
    "FACES_DISABLED": "Face recognition is off",
    "FACES_NOT_FOR_SOURCE": "Face recognition is not on for this source",
    "FACE_CONSENT_REQUIRED": "Agreeing to how face data is handled is required first",
    "PERSON_NAME_TAKEN": "Another person already has this name",
    "FACE_IGNORED": "This face belongs to someone you chose to ignore, so it cannot be confirmed",
    "BENCH_GOLDEN_TOO_SMALL": "The golden set needs at least {min} labelled photos and {per_class} per class ({n} so far)",
    "PRESET_INVALID": "This organize preset file is invalid or unsafe ({reason} at {pointer}); nothing was imported",
    "PRESET_TOO_NEW": "This file comes from a newer version (format {found}; this version supports up to {supported})",
    "PRESET_TOO_LARGE": "The file is too large (limit {max} bytes)",
    "PRESET_KEY_TAKEN": "An organize preset named “{key}” already exists",
    "ASSISTANT_ENDPOINT_INSECURE": "An external service must use https (only 127.0.0.1 may use http): {url}",
    "GPU_BUDGET_EXCEEDED": "This AI assistant used today's GPU budget (600 s); it resets in {retry_after_s} s",
    "MODEL_REMOTE_CODE_UNCONFIRMED": "This model runs its own code on your computer ({files}); review and confirm it first",
    "IMMICH_UNREACHABLE": "The Immich server cannot be reached",
    "IMMICH_AUTH_FAILED": "Immich refused the API key",
    "QUERY_EXPIRED": "The dropped photo was removed from memory after 10 minutes, for privacy",
    "APPLY_INTERRUPTED": "Applying broke off and some items were not carried out; the rest can be undone, no file is lost",
    "KEPT_COPY_MISSING": "The copy to keep is no longer in its place, so the other one was not moved; these files were not touched",
    "KEPT_COPY_SAME_FILE": "It is a second name of the very file to keep, and moving it would leave none, so it was not moved",
    "KEPT_FOR_ANOTHER": "An earlier clean-up kept it for another photo that is still in the trash, so it was not moved",
    "SELECTION_CHANGED": "The photos changed after they were chosen; no file was touched. Choose them again and make a new plan",
    "PATH_VIOLATION": "The destination name cannot be used (reserved, illegal characters or outside the root); skipped",
    "CONFIRM_TEXT_MISMATCH": "The confirmation text does not match (expected “{expected}”)",
    "NOT_FOUND": "This item was not found (it may not exist, or it is outside this token's folders)",
    "INVALID_ARGUMENT": "The arguments do not match the tool's schema: {detail}",
    "RATE_LIMITED": "Too many calls; retry in {retry_after_s} s",
    "MCP_JOB_LIMIT": "An AI assistant can run at most {n} jobs at a time",
    "SCOPE_TOO_LARGE": "More than {max} photos: too many for an AI assistant at once",
    "SELECTION_TOO_LARGE": "The selection has more than {max} photos",
    "SELECTION_INVALID": "The selection_id is invalid, expired or belongs to another token",
    "CURSOR_INVALID": "The page cursor is invalid or expired",
    "TARGET_NOT_WRITABLE": "The target folder is not writable or is outside this token's folders",
    "TEMPLATE_INVALID": "The path template is invalid: {detail}",
    "PATH_INVALID": "A path must be relative and stay inside its root",
    "PLAN_NOT_DRAFT": "The plan is no longer a draft awaiting approval ({status})",
    "PLAN_NOT_APPLIED": "The plan has not been applied, so there is nothing to undo",
    "JOB_NOT_CANCELLABLE": "The job is {status} and cannot be cancelled",
    "MCP_APPLY_REQUESTS_DISABLED": "This workspace does not let AI assistants request applying a plan",
    "MCP_FACES_DISABLED": "Face features are not available to AI assistants",
    "MCP_INSUFFICIENT_SCOPE": "This token lacks the “{scope}” permission",
    "SELECTION_EMPTY": "No photos match",
    "APPROVAL_EXPIRED": "The approval request expired (30 minutes)",
    "APPROVAL_NOT_PENDING": "This request has already been decided ({status})",
    "WORKER_OFFLINE": "Worker “{name}” has been offline for {duration}; features that need it are paused",
    "WORKER_VERSION_MISMATCH": "Worker version {w} is not compatible with server {s}",
    "GPU_NOT_FOUND": "No usable GPU was found; the CPU will be used (slower)",
    "GPU_DRIVER_TOO_OLD": "GPU driver {v} is too old; {min} or newer is required",
    "GPU_ARCH_UNSUPPORTED": "Your {gpu} ({sm}) needs a newer runtime pack",
    "GPU_BUSY_EXTERNAL": "Another program is using {gb} GB of VRAM ({process})",
    "GPU_DOCKER_NO_PASSTHROUGH": "The container cannot see the GPU; the NVIDIA runtime may not be enabled",
    "VRAM_INSUFFICIENT": "{model} needs about {need} GB of VRAM; your GPU has {total} GB",
    "VRAM_SEQUENTIAL": "Cannot load together with the embedding model; they will take turns (about {pct}% longer)",
    "RAM_INSUFFICIENT": "{need} GB of system memory is required; you have {total} GB",
    "PERF_CPU_ONLY_SLOW": "Only the CPU can run this; {n} photos will take about {eta}",
    "RUNTIME_PACK_MISSING": "The “{pack}” runtime pack is required ({size})",
    "RUNTIME_PACK_BROKEN": "“{pack}” cannot start: {reason}",
    "RUNTIME_UNSUPPORTED_PLATFORM": "{runtime} does not support {os} (vLLM supports Linux/WSL2 only)",
    "RUNTIME_CRASHED": "The inference process stopped unexpectedly (restarted automatically {n} times)",
    "RUNTIME_TIMEOUT": "The model timed out; retrying with lower concurrency",
    "ORT_EP_UNAVAILABLE": "{ep} acceleration is unavailable; faces and taggers will use the CPU",
    "WSL_GPU_UNAVAILABLE": "WSL2 cannot see the GPU, so vLLM cannot run",
    "OLLAMA_NOT_RUNNING": "Cannot reach Ollama ({url})",
    "EXTERNAL_ENDPOINT_UNREACHABLE": "Cannot reach the external model service {url}",
    "DECODE_HEIC_MISSING": "HEIC cannot be decoded; {n} iPhone photos will be skipped",
    "DECODE_RAW_MISSING": "RAW files cannot be read; {n} files will be skipped",
    "DECODE_FAILED": "{n} files are damaged or unsupported and were skipped",
    "FFMPEG_MISSING": "ffmpeg is missing; {n} videos will be skipped (no thumbnails)",
    "DB_SCHEMA_TOO_NEW": "The database was created by a newer version of the app ({found}); this version cannot downgrade it and nothing was changed",
    "DESK_WEBVIEW_MISSING": "WebKitGTK 4.1 ({lib}) is missing, so the Linux desktop app cannot open its window; nothing was changed",
    "DATA_LAYOUT_TOO_NEW": "This data folder was created by a newer version of the app (layout {found}); this version cannot use it and nothing was changed",
    "DISK_INSUFFICIENT_DB": "The disk holding the database is full ({free} left); startup stopped and no data was deleted",
    "DISK_INSUFFICIENT_MODELS": "Not enough space for models: {req} needed, {free} left",
    "DISK_INSUFFICIENT_OUTPUT": "Not enough output space: {req} needed including queued files, {free} left",
    "DISK_INSUFFICIENT_THUMBS": "Not enough space for thumbnails: about {req} needed, {free} left",
    "DISK_LOW_THUMBS": "The thumbnail folder has {free} left and will drop below {pct}% after processing",
    "FS_PERMISSION_DENIED": "No permission to read “{path}”",
    "FS_ROOT_NOT_ALLOWED": "“{path}” is not inside a folder the worker is allowed to use",
    "FS_ROOT_UNAVAILABLE": "“{root}” is not reachable right now (NAS not mounted?)",
    "FS_NOT_WRITABLE": "Cannot write to “{path}”",
    "NET_UNREACHABLE": "Cannot connect to {host}",
    "NET_TLS_INTERCEPTED": "The connection certificate is not trusted (company proxy?)",
    "HF_AUTH_REQUIRED": "This model needs a Hugging Face login token",
    "HF_GATED_ACCESS_PENDING": "You need to accept the terms of {model} on the Hugging Face website first",
    "LICENSE_CONSENT_REQUIRED": "You need to accept {license} before using {model}",
    "MODEL_NOT_INSTALLED": "{model} ({size}) is needed and not downloaded yet",
    "MODEL_DOWNLOADING": "{model} is downloading ({pct}%); this unlocks automatically when it finishes",
    "MODEL_FILES_MISSING": "The files of {model} are missing (was the external folder moved?)",
    "MODEL_CORRUPT": "{model} failed file verification",
    "MODEL_LOAD_FAILED": "Cannot load {model}: {reason}",
    "MODEL_OOM": "Out of GPU memory; retried automatically with a smaller batch",
    "MODEL_CAPABILITY_MISMATCH": "{model} does not support {task}",
    "MODEL_IN_USE": "{model} is used by {n} jobs",
    "DL_CHECKSUM_MISMATCH": "The downloaded file does not match the expected hash (already retried)",
    "DL_RATE_LIMITED": "The download source is rate-limiting; retrying automatically in {s} s",
    "DL_NOT_FOUND": "The remote file was not found (the model catalogue may be out of date)",
    "DL_UNVERIFIED_SOURCE": "Only a mirror's metadata is available; the official hash cannot be verified",
    "NET_PORT_IN_USE": "Port {port} is used by {process}",
    "TIME_SKEW": "The system clock differs from the server by {s} seconds",
    "JOB_NOTHING_TO_DO": "Every photo has already been processed (100% cache hits)",
    "JOB_CONFLICT_RUNNING": "Another plan for this folder is not finished",
    "SEARCH_INDEX_INCOMPLETE": "{n} photos have no search vectors yet; results may be incomplete",
    "SEARCH_MODEL_MISMATCH": "The search index was built with {old}, which differs from the current default {new}",
    "PLAN_STALE": "{n} files changed after the plan was created",
    "OUTPUT_TARGET_INSIDE_SOURCE": "The output folder is inside the source folder, which would process files twice",
    "UNDO_TARGET_MODIFIED": "{n} organized files were modified afterwards and cannot be restored safely",
    "EGRESS_POLICY_BLOCKS": "This workspace's privacy settings do not allow sending images to external services",
    "PERMISSION_DENIED_ROLE": "The {permission} permission is required",
    "MCP_DISABLED": "The MCP server is not enabled",
    "MCP_TOKEN_INVALID": "The MCP token is invalid or expired",
    "CHECK_CRASHED": "The environment check “{check}” itself failed",
    "PACK_SIGNATURE_INVALID": "The signature of the “{pack}” runtime pack is invalid; installation was refused",
    "PACK_INCOMPATIBLE": "“{pack}” version {v} is not compatible with this app (needs pack_api {range})",
    "FS_FILE_LOCKED": "“{path}” is in use by another program (retried {n} times)",
    "DL_REMOTE_CHANGED": "The remote file changed while resuming; it was downloaded again from the start",
    "DL_MIRROR_FAILED": "The mirror {mirror} failed; switched back to the official source",
    "VRAM_OFFLOAD": "Not enough VRAM to fit {model} on the GPU; some layers run on the CPU (about {pct}% slower)",
    "MODEL_NOT_PINNED": "This variant has not been hash-pinned yet, so it cannot be downloaded safely",
    "PACK_CHECKSUM_MISMATCH": "The “{pack}” runtime pack file does not match the signed index; it was rejected and the staging area cleaned",
    "PACK_UNSAFE_ARCHIVE": "The “{pack}” runtime pack contents are unsafe ({reason}); installation was refused",
}

ROW = re.compile(r"^\| (\d+) \| `([A-Z_]+)` \| ([^|]+) \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$")


def rows() -> list[tuple[str, str, str, str, str]]:
    out = []
    for line in SPEC.read_text(encoding="utf-8").splitlines():
        m = ROW.match(line.strip())
        if m:
            out.append((m.group(2), m.group(3).strip(), m.group(4).strip(), m.group(5).strip(), m.group(6).strip()))
    return out


OPEN, CLOSE = "（(「“", "）)」”"


def _title(msg: str, seps: str) -> str:
    """The first clause — never cut inside brackets or quotes (I18N-010)."""
    depth = 0
    for i, ch in enumerate(msg):
        if ch in OPEN:
            depth += 1
        elif ch in CLOSE:
            depth = max(0, depth - 1)
        elif depth == 0 and ch in seps and i > 0:
            return msg[:i]
    return msg


# English titles where the sentence is built differently from the Chinese one: the same variables as the zh title
EN_TITLE: dict[str, str] = {
    "BENCH_GOLDEN_TOO_SMALL": "Not enough labelled photos in the golden set",
    "DISK_LOW_THUMBS": "The thumbnail folder has {free} left",
    "FS_FILE_LOCKED": "“{path}” is in use by another program",
    "SEARCH_MODEL_MISMATCH": "The search index was built with {old}",
    "VRAM_OFFLOAD": "Not enough VRAM to fit the whole model on the GPU",
}


def build() -> dict[str, dict[str, dict[str, str]]]:
    zh, en = {}, {}
    for code, sev, msg_zh, cta_zh, cta_en in rows():
        msg_en = EN[code]
        zh[code] = {"title": _title(msg_zh, "，："), "message": msg_zh, "cta": cta_zh, "severity": sev}
        en[code] = {
            "title": EN_TITLE.get(code) or _title(msg_en, ";:"),
            "message": msg_en,
            "cta": cta_en,
            "severity": sev,
        }
    return {"zh-TW": zh, "en": en}


# 08 §8.3: single-user wording. The overlay holds only the entries whose text changes.
SOLO = {
    "zh-TW": [(r"\s*Workspace\s*", "圖庫"), (r"工作區", "圖庫"), (r"\s*Worker\s*", "本機引擎")],
    "en": [
        (r"\bWorkspace\b", "Library"),
        (r"\bworkspace\b", "library"),
        (r"\bWorker\b", "Local engine"),
        (r"\bworker\b", "local engine"),
    ],
}


def solo(data: dict[str, dict[str, dict[str, str]]]) -> dict[str, dict[str, dict[str, str]]]:
    out: dict[str, dict[str, dict[str, str]]] = {}
    for lang, entries in data.items():
        o: dict[str, dict[str, str]] = {}
        for code, e in entries.items():
            changed = {}
            for k, v in e.items():
                if k == "severity":
                    continue
                w = v
                for a, b in SOLO[lang]:
                    w = re.sub(a, b, w)
                if w != v:
                    changed[k] = w
            if changed:
                o[code] = changed
        out[f"solo.{lang}"] = o
    return out


def main() -> int:
    data = build()
    bad = []
    for lang, d in {**data, **solo(data)}.items():
        text = json.dumps(d, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        p = OUT / f"errors.{lang}.json"
        if "--check" in sys.argv:
            if not p.exists() or p.read_text(encoding="utf-8") != text:
                bad.append(str(p))
        else:
            p.write_text(text, encoding="utf-8")
    if bad:
        print("out of date:", *bad)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
