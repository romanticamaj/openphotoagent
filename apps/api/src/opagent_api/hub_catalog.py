"""Read-only Hugging Face metadata discovery (ADR-0060). Never resolve, install or execute a search result."""

from __future__ import annotations

import asyncio
import json
import re
from datetime import UTC, datetime
from typing import Any, Literal

import httpx
from fastapi import HTTPException
from opagent_registry.loader import Registry
from pydantic import BaseModel, ConfigDict, Field, StrictBool

URL = "https://huggingface.co/api/models"
FIELDS = ["tags", "gated", "disabled", "private", "createdAt", "likes", "downloads", "pipeline_tag"]
TASK_TAGS = {
    "vision": "image-text-to-text",
    "classify": "zero-shot-image-classification",
    "retrieve": "image-text-retrieval",
    "video": "video-text-retrieval",
    "video_qa": "video-text-to-text",
}
BROWSE_TASKS = ("vision", "classify", "video")
REPO = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,95}/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,95}")
# changed by others to drop a model's refusals: shown, but not what 「優先推薦」 puts first (MDL-HUB-011)
ALTERED = re.compile(r"ablit|uncensor|heretic|unfilter|jailbr|nsfw|decensor", re.IGNORECASE)
PRIORITY = {"catalog": 2, "documented": 1, "review": 0}
MEDIA_NAME = re.compile(
    r"\.(?:jpe?g|png|heic|heif|webp|tiff?|gif|avif|bmp|dng|cr[23]|nef|arw|raf|orf|rw2|pef|srw|nrw|"
    r"mp4|mov|m4v|webm|mkv|avi|mpg|mpeg|mts|m2ts|3gp|wmv|mxf|flv|3g2|raw|xmp|aae)(?:$|[ /])",
    re.IGNORECASE,
)
PASTED_KEY = re.compile(r"(?:^|[ /])(?:hf_|opagent_pat_|github_pat_|ghp_)[a-z0-9_-]{12,}", re.IGNORECASE)


class CatalogSearch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    online: StrictBool
    query: str = Field(
        default="", max_length=96, pattern=r"^([a-zA-Z0-9_][a-zA-Z0-9 _.-]*(/[a-zA-Z0-9_][a-zA-Z0-9 _.-]*)?)?$"
    )
    task: Literal["all", "vision", "classify", "retrieve", "video", "video_qa"] = "all"
    sort: Literal["recommended", "newest", "downloads"] = "recommended"


def pinned_repos(registry: Registry) -> dict[str, str]:
    """Map exact original and converted repositories to a vetted *local* card, never to the Hub revision."""
    repos: dict[str, str] = {}
    for model in registry.models.values():
        if model.status != "valid" or model.source != "builtin" or model.spec.kind.startswith("face_"):
            continue
        for v in model.spec.variants:
            if model.pin_state.get(v.id) != "pinned" or v.trust_remote_code:
                continue
            if model.spec.source.hf_repo:
                repos[model.spec.source.hf_repo] = model.spec.id
            for f in v.files:
                repos[f.repo] = model.spec.id
    return repos


def _count(value: Any) -> int | None:
    return value if type(value) is int and 0 <= value < 2**53 else None


def _entry(row: Any, repos: dict[str, str]) -> dict[str, Any] | None:
    if not isinstance(row, dict) or row.get("private") is not False or row.get("disabled") is not False:
        return None
    repo = row.get("id")
    if not isinstance(repo, str) or not REPO.fullmatch(repo) or ".." in repo:
        return None
    raw = row.get("tags")
    tags = [s.lower() for s in raw if isinstance(s, str) and len(s) <= 80] if isinstance(raw, list) else []
    formats = [fmt for fmt in ("gguf", "onnx", "safetensors") if fmt in tags]
    license_id = next((s[8:] for s in tags if re.fullmatch(r"license:[a-z0-9][a-z0-9.+_-]{0,48}", s)), None)
    local = repos.get(repo)
    gated = row.get("gated") is not False
    custom = "custom_code" in tags
    known = bool(formats) and license_id not in (None, "other", "unknown") and not gated and not custom
    try:
        dt = datetime.fromisoformat(str(row.get("createdAt")))
        created = dt.astimezone(UTC).isoformat() if dt.tzinfo else None
    except (ValueError, OverflowError):
        created = None
    pipeline = row.get("pipeline_tag")
    return {
        "repo": repo,
        "created": created,
        "pipeline": pipeline if isinstance(pipeline, str) and re.fullmatch(r"[a-z0-9-]{1,56}", pipeline) else None,
        "formats": formats,
        "license": license_id,
        "gated": gated,
        "custom_code": custom,
        "likes": _count(row.get("likes")),
        "downloads": _count(row.get("downloads")),
        "local_model": local,
        "priority": "catalog" if local else "documented" if known else "review",
    }


async def _fetch(client: httpx.AsyncClient, body: CatalogSearch, task: str, limit: int) -> list[Any]:
    # Query by tag, not just pipeline: video search encoders also appear under feature extraction.
    metric = "downloads" if body.sort == "downloads" or (body.sort == "recommended" and body.query) else "createdAt"
    params: dict[str, Any] = {"expand": FIELDS, "limit": limit, "sort": metric, "direction": "-1"}
    if task != "all":
        params["filter"] = TASK_TAGS[task]
    if body.query:
        params["search"] = body.query
    async with client.stream("GET", URL, params=params) as response:
        if response.status_code == 429:
            raise HTTPException(429, detail={"code": "HUB_RATE_LIMITED"})
        response.raise_for_status()
        content = bytearray()
        async for part in response.aiter_bytes(chunk_size=32768):
            content.extend(part)
            if len(content) > 1_048_576:
                raise ValueError("oversized response")
    rows = json.loads(content)
    if not isinstance(rows, list):
        raise ValueError("expected a list")
    return rows[:limit]


async def discover(body: CatalogSearch, registry: Registry) -> dict[str, Any]:
    if not body.online:
        raise HTTPException(422, detail={"code": "HUB_ONLINE_REQUIRED"})
    if MEDIA_NAME.search(body.query) or PASTED_KEY.search(body.query):
        raise HTTPException(422, detail={"code": "HUB_INVALID_QUERY"})
    tasks = BROWSE_TASKS if body.task == "all" and not body.query else (body.task,)
    try:
        async with (
            asyncio.timeout(10),
            httpx.AsyncClient(timeout=6, follow_redirects=False, trust_env=False) as client,
        ):
            groups = await asyncio.gather(*(_fetch(client, body, task, 30 // len(tasks)) for task in tasks))
    except (TimeoutError, httpx.TimeoutException):
        raise HTTPException(504, detail={"code": "HUB_TIMEOUT"}) from None
    except (ValueError, httpx.HTTPError, RecursionError):
        raise HTTPException(502, detail={"code": "HUB_UNAVAILABLE"}) from None

    repos = pinned_repos(registry)
    unique = {item["repo"]: item for group in groups for row in group if (item := _entry(row, repos))}
    items = list(unique.values())
    items.sort(key=lambda item: item["downloads"] or 0, reverse=True)
    if body.sort != "downloads":
        items.sort(key=lambda item: item["created"] or "", reverse=True)
    if body.sort == "recommended":
        q = body.query.casefold()
        items.sort(key=lambda item: q in (item["repo"].casefold(), item["repo"].split("/")[1].casefold()), reverse=True)
        items.sort(key=lambda item: PRIORITY[item["priority"]], reverse=True)
        items.sort(key=lambda item: not item["local_model"] and bool(ALTERED.search(item["repo"])))
    for item in items:
        if item["created"]:
            item["created"] = item["created"][:10]
    return {"items": items}
