"""Organize / preview job flow on the control plane (02 §4.1). Pure planning; no file access (invariant 1).

scan pages -> asset upsert -> (by-date) plan | (model presets) label items -> results -> decide -> plan
"""

from __future__ import annotations

from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from opagent_core.config_hash import config_hash
from opagent_core.decide import Policy
from opagent_core.ids import uuid7
from opagent_core.path_template import TemplateError, compile_template, folder_ok, hidden_char
from opagent_core.planner import PlanItem, assign_collisions, plan, summarize
from opagent_core.preview import stratified_sample
from opagent_core.rules import load_preset
from opagent_core.state_machine import JobStatus
from opagent_db.schema import (
    asset,
    asset_location,
    index_outbox,
    job,
    job_item,
    output_action,
    output_plan,
    result,
    source,
    worker,
    worker_task,
)
from sqlalchemy import ARRAY, Text, any_, cast, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from . import queue as q
from .db import among, offset_minutes, set_job_status, to_aware
from .operations import ensure_operation, set_op_status
from .state import DEFAULT_WS

PRESETS_DIR = Path(__file__).resolve().parent / "presets" / "builtin"  # package data (ADR-0023)
ACTIVE_JOB = ("queued", "running", "paused", "planning", "applying", "cancelling")


@lru_cache(maxsize=8)
def _builtin(key: str) -> Any:
    return load_preset((PRESETS_DIR / f"{key}.yaml").read_text(encoding="utf-8"))


def preset(key: str, categories: list[dict[str, Any]] | None = None, c: Any = None) -> Any:
    """Built-in preset, an imported one (needs ``c``), or ``custom``: the by-content pipeline and output rules with
    the user's categories plus the automatic 「其他」 (03 §3.3)."""
    if key != "custom":
        if c is not None and not (PRESETS_DIR / f"{key}.yaml").is_file():
            import yaml

            from .routes_presets import user_doc

            doc = user_doc(c, key)
            if doc is None:
                raise KeyError(key)
            return load_preset(yaml.safe_dump(doc["preset"], allow_unicode=True))  # validated at import
        return _builtin(key)
    from dataclasses import replace

    base = _builtin("by-content-12")
    cats = [
        {
            "key": c["key"],
            "zh-TW": c.get("name") or c["key"],
            "en": c.get("name") or c["key"],
            "description": {"zh-TW": c.get("description", ""), "en": c.get("description", "")},
            "examples": list(c.get("examples") or []),
        }
        for c in categories or []
        if c.get("key") and c["key"] != "other"
    ]
    other = next(c for c in base.categories if c["key"] == "other")
    return replace(base, key="custom", categories=[*cats, other])


def task_config_for(
    preset_key: str, categories: list[dict[str, Any]] | None = None, c: Any = None
) -> dict[str, Any] | None:
    p = preset(preset_key, categories, c)
    if not p.task_configs:
        return None
    tc = dict(p.task_configs[0])
    tc["categories"] = [x["key"] for x in p.categories]
    # built-in rules (e.g. screenshots → documents) only apply when their target category exists
    tc["rules"] = [r for r in tc.get("rules") or [] if r.get("then") in tc["categories"]]
    # English names/descriptions feed the SigLIP2 prompts and the VLM enum (03 §3.3); display names stay zh/en.
    # Example photos become prototypes; their locations are part of the config hash (invariant 7).
    tc["classes"] = [
        {
            "id": x["key"],
            "name": x.get("en", x["key"]),
            "description": (x.get("description") or {}).get("en", ""),
            **({"examples": _example_refs(c, x["examples"])} if x.get("examples") and c is not None else {}),
        }
        for x in p.categories
    ]
    return tc


NAME_RULES = (
    "資料夾與檔名不能使用系統保留名稱（CON、NUL、COM1…）、換行或看不見的字元、"
    '< > : " | ? * \\，結尾不能是空白或句點，也不能是 .opagent-trash'
)


def template_refused(e: TemplateError) -> HTTPException:
    detail = f"{e}。{NAME_RULES}。" if e.code == "TEMPLATE_NAME_INVALID" else str(e)
    return HTTPException(422, detail={"code": "TEMPLATE_INVALID", "params": {"detail": detail, "reason": e.code}})


def check_target(sub_path: str) -> None:
    """The destination folder of any plan. Refused when asked for: the sandbox would refuse every file later."""
    if not folder_ok(sub_path.strip("/")):
        raise HTTPException(422, detail={"code": "PATH_INVALID", "params": {"detail": NAME_RULES}})


def check_rules(c: Any, preset_key: str, categories: list[dict[str, Any]] | None) -> None:
    """The names a plan of this preset is going to write, before any photo is read (CORE-TPL-026)."""
    try:
        if tpl := preset_template(c, preset_key):
            compile_template(tpl)
        if any(hidden_char(str(x.get("name") or "")) for x in categories or []):
            raise TemplateError("TEMPLATE_NAME_INVALID")
    except TemplateError as e:
        raise template_refused(e) from None


def _example_refs(c: Any, asset_ids: list[str]) -> list[dict[str, str]]:
    rows = c.execute(
        select(asset_location.c.asset_id, source.c.root_alias, asset_location.c.rel_path, asset.c.content_hash)
        .join(source, source.c.id == asset_location.c.source_id)
        .join(asset, asset.c.id == asset_location.c.asset_id)
        .where(asset_location.c.asset_id.in_(asset_ids), asset_location.c.missing.is_(False))
        .order_by(asset_location.c.asset_id, asset_location.c.rel_path)
    ).all()
    seen: dict[str, dict[str, str]] = {}
    for r in rows:
        seen.setdefault(r.asset_id, {"root_alias": r.root_alias, "rel": r.rel_path, "content_hash": r.content_hash})
    return [seen[a] for a in asset_ids if a in seen]


def upsert_entries(st: Any, c: Any, src_id: str, entries: list[dict[str, Any]]) -> None:
    now = st.clock.now()
    for e in entries:
        taken = datetime.fromisoformat(e["taken_at"]) if e.get("taken_at") else None
        mtime = datetime.fromisoformat(e["mtime"])
        aid = c.execute(
            pg_insert(asset)
            .values(
                id=uuid7(st.clock),
                workspace_id=DEFAULT_WS,
                content_hash=e["content_hash"],
                size_bytes=e["size"],
                taken_at=taken,
                taken_at_offset_min=offset_minutes(taken) if taken else None,
                date_source=e.get("date_source"),
                width=e.get("width"),
                height=e.get("height"),
                thumbhash=e.get("thumbhash"),
                phash=e.get("phash"),
                dhash=e.get("dhash"),
                exif=e.get("exif") or {},
                local_at=(taken or mtime).replace(tzinfo=None),
            )
            .on_conflict_do_update(
                index_elements=["workspace_id", "content_hash"],
                set_={
                    "size_bytes": e["size"],
                    "local_at": func.coalesce(asset.c.local_at, (taken or mtime).replace(tzinfo=None)),
                },
            )
            .returning(asset.c.id)
        ).scalar_one()
        c.execute(
            pg_insert(asset_location)
            .values(
                id=uuid7(st.clock),
                asset_id=aid,
                source_id=src_id,
                rel_path=e["rel"],
                mtime=mtime,
                mtime_offset_min=offset_minutes(mtime),
                size=e["size"],
                last_seen_at=now,
            )
            .on_conflict_do_update(
                index_elements=["source_id", "rel_path"],
                set_={"asset_id": aid, "mtime": mtime, "size": e["size"], "missing": False, "last_seen_at": now},
            )
        )


def mark_trashed(c: Any, action_ids: list[str], worker_id: str, back: bool = False) -> None:
    """A file a plan moved to the trash is not in the library until it is put back (TRASH-026): waiting for the next
    scan to notice, the duplicates page went on offering it as the copy to keep. ``action_ids``: only the files this
    report changed, since another plan may have moved the others in between (TRASH-031)."""
    a = output_action.c
    rows = c.execute(select(a.src_alias, a.src_rel, a.src_hash).where(among(a.id, action_ids), a.action == "trash"))
    _mark(c, [tuple(r) for r in rows], worker_id, missing=not back)


def mark_kept_missing(c: Any, plan_id: str, action_ids: list[str], worker_id: str) -> None:
    """The worker did not find the copy a clean-up keeps: it is not offered again, or a new plan would name it again
    and fail the same way until the next scan (TRASH-030). A scan that finds it brings it back."""
    a = output_action.c
    named = c.execute(select(a.payload["keep"]).where(a.plan_id == plan_id, among(a.id, action_ids))).scalars()
    _mark(c, [(k["alias"], k["rel"], k["hash"]) for k in named if k], worker_id, missing=True)


def _mark(c: Any, files: list[tuple[str, str, str]], worker_id: str, *, missing: bool) -> None:
    """Under every name each file has, and only while the name still stands for that photo (TRASH-033)."""
    from . import labels
    from .same_file import keys

    file_of = keys(c)
    wanted = {(file_of(worker_id, alias, rel), digest) for alias, rel, digest in files}
    if not wanted:
        return
    loc = asset_location.c
    rows = c.execute(
        select(loc.id, loc.asset_id, loc.rel_path, source.c.root_alias, asset.c.content_hash)
        .join(source, source.c.id == loc.source_id)
        .join(asset, asset.c.id == loc.asset_id)
        .where(
            source.c.worker_id == worker_id,
            loc.missing.is_not(missing),
            among(asset.c.content_hash, {digest for _file, digest in wanted}),
        )
    ).all()
    hit = [r for r in rows if (file_of(worker_id, r.root_alias, r.rel_path), r.content_hash) in wanted]
    if hit:
        c.execute(update(asset_location).where(among(loc.id, [r.id for r in hit])).values(missing=missing))
        c.execute(insert(index_outbox), [{"asset_id": i} for i in sorted({r.asset_id for r in hit})])
        labels.drain_index(c)


def finish_scan(st: Any, c: Any, t: Any) -> None:
    """Locations not seen by this scan are marked missing (moved / deleted files), then the job continues."""
    src_id = t.payload["source_id"]
    started = datetime.fromisoformat(t.payload["scan_started_at"])
    c.execute(
        update(asset_location)
        .where(asset_location.c.source_id == src_id, asset_location.c.last_seen_at < started)
        .values(missing=True)
    )
    c.execute(update(source).where(source.c.id == src_id).values(last_scan_at=st.clock.now()))
    j = c.execute(select(job).where(job.c.id == t.job_id)).first()
    if j is not None:
        try:
            after_scan(st, c, j, t)
        except KeyError as e:  # an imported preset deleted during the scan (ORG-011)
            set_job_status(c, j.id, JobStatus.failed, st.clock, error=f"preset {e} no longer exists")


def _source_assets(c: Any, src_id: str) -> Any:
    return c.execute(
        select(
            asset_location.c.asset_id,
            asset_location.c.rel_path,
            asset_location.c.mtime,
            asset_location.c.mtime_offset_min,
            asset.c.content_hash,
            asset.c.taken_at,
            asset.c.taken_at_offset_min,
            asset.c.date_source,
        )
        .join(asset, asset.c.id == asset_location.c.asset_id)
        .where(asset_location.c.source_id == src_id, asset_location.c.missing.is_(False))
        .order_by(asset_location.c.rel_path)
    ).all()


def worker_fingerprint(c: Any, worker_id: str | None, task: str) -> str:
    caps = c.execute(select(worker.c.capabilities).where(worker.c.id == worker_id)).scalar() or {}
    return str((caps.get("models") or {}).get(task) or "unknown")


def after_scan(st: Any, c: Any, j: Any, t: Any) -> None:
    params = j.params
    tc = task_config_for(params["preset"], params.get("categories"), c)
    rows = _source_assets(c, t.payload["source_id"])
    if tc is None:
        return build_plan(st, c, j, rows)
    fp = worker_fingerprint(c, t.worker_id, tc["task_type"])
    if j.kind == "preview":
        sample = stratified_sample(
            [
                {
                    "id": r.asset_id,
                    "folder": r.rel_path.rsplit("/", 1)[0] if "/" in r.rel_path else "",
                    "month": (r.taken_at or r.mtime).strftime("%Y-%m"),
                }
                for r in rows
            ],
            k=int(params.get("k", 10)),
            seed=int(params.get("seed", 42)),
        )
        keep = set(sample)
        rows = [r for r in rows if r.asset_id in keep]
    c.execute(update(job).where(job.c.id == j.id).values(params={**params, "task_config": tc, "fingerprint": fp}))
    q.create_label_items(
        c,
        st.clock,
        j.id,
        [(r.asset_id, t.payload["root_alias"], r.rel_path) for r in rows],
        tc,
        fp,
        lane="interactive" if j.kind == "preview" else "normal",
    )
    if j.kind == "organize":
        from .labels import ask_known

        ask_known(st, c, j.id)
    maybe_finish(st, c, j.id)


def _plan_sidecars(
    st: Any,
    c: Any,
    pid: str,
    planned: list[Any],
    rows: list[Any],
    labels: dict[str, dict[str, Any]] | None,
    root_alias: str,
    target: dict[str, Any],
    sidecars: set[str],
) -> None:
    """``<stem>.opagent.json`` next to every organized photo and one ``opagent-export.csv`` per batch (02 §6, ORG-006).
    Written through the journal like any output, so undo removes them (invariant 3)."""
    import posixpath

    from opagent_db.schema import result

    by_row = {r.asset_id: r for r in rows}
    now = st.clock.now().isoformat()
    seq = c.execute(select(func.count()).select_from(output_action).where(output_action.c.plan_id == pid)).scalar_one()
    acts, records = [], []
    for a in planned:
        r = by_row.get(a.asset_id)
        lab = (labels or {}).get(a.asset_id) or {}
        res = c.execute(
            select(result.c.caption, result.c.tags, result.c.model_fingerprint)
            .where(result.c.asset_id == a.asset_id)
            .order_by(result.c.created_at.desc())
            .limit(1)
        ).first()
        rec = {
            "schema": "opagent.sidecar/1",
            "file": posixpath.basename(a.dst_rel),
            "source": a.src_rel,
            "content_hash": a.src_hash,
            "taken_at": (to_aware(r.taken_at, r.taken_at_offset_min) or r.taken_at).isoformat()  # the photo's clock
            if r is not None and r.taken_at
            else None,
            "date_source": a.date_source,
            "category": lab.get("category_key"),
            "decision": lab.get("decision"),
            "decided_by": lab.get("source"),
            "confidence": round(float(lab["confidence"]), 4) if lab.get("confidence") is not None else None,
            "caption": res.caption if res else None,
            "tags": [str(t) for t in (res.tags or [])] if res else [],
            "model_fingerprint": res.model_fingerprint if res else None,
            "generated_at": now,
        }
        records.append(rec)
        if "json" in sidecars:
            stem = posixpath.splitext(a.dst_rel)[0]
            acts.append(("sidecar_json", a, f"{stem}.opagent.json", rec))
    if "csv" in sidecars:
        from opagent_core.export import to_csv

        cols = ["file", "source", "category", "decision", "confidence", "caption", "tags", "taken_at", "generated_at"]
        # captions/tags are untrusted text: to_csv quotes and defuses spreadsheet formulas (OUT-EXE-021, invariant 6)
        text = to_csv([{**rec, "tags": ";".join(rec["tags"])} for rec in records], cols)
        sub = target.get("sub_path", "").strip("/")
        acts.append(
            (
                "sidecar_csv",
                planned[0],
                posixpath.join(sub, "opagent-export.csv") if sub else "opagent-export.csv",
                {"text": text},
            )
        )
    c.execute(
        insert(output_action),
        [
            {
                "id": uuid7(st.clock),
                "plan_id": pid,
                "seq": seq + i,
                "asset_id": a.asset_id,
                "action": op,
                "src_alias": root_alias,
                "src_rel": a.src_rel,
                "dst_alias": target["root_alias"],
                "dst_rel": dst,
                "src_hash": a.src_hash,
                "payload": payload,
            }
            for i, (op, a, dst, payload) in enumerate(acts)
        ],
    )


def maybe_finish(st: Any, c: Any, job_id: str) -> None:
    j = c.execute(select(job).where(job.c.id == job_id)).first()
    if j is None or j.status != "running" or j.kind not in ("organize", "preview", "label"):
        return
    open_items = c.execute(
        select(func.count())
        .select_from(job_item)
        .where(job_item.c.job_id == job_id, job_item.c.status.in_(("pending", "leased", "running")))
    ).scalar_one()
    if open_items:
        return
    if (
        j.kind == "label"
    ):  # labels only (run_labeling_job): the legal "label, no output" path, never a plan (CORE-SM-005)
        for s in (JobStatus.planning, JobStatus.awaiting_approval):
            set_job_status(c, job_id, s, clock=st.clock)
        set_job_status(c, job_id, JobStatus.completed, clock=st.clock, finished_at=st.clock.now())
        from .routes_caption import topup

        topup(st, c)  # the new captions join the meaning index in use (SRCH-R2-013)
        from .routes_duplicates import regroup

        regroup(st, c)  # the new vectors join the near-duplicate groups search folds (SRCH-DUP-005)
        return
    if j.kind == "preview":
        if j.params.get("preview_ready"):
            return
        c.execute(update(job).where(job.c.id == job_id).values(params={**j.params, "preview_ready": True}))
        _queue_estimate(st, c, j)
        return
    src_id = j.params["source_id"]
    build_plan(st, c, j, _source_assets(c, src_id))


ESTIMATE_CAP = 5000  # embed at most this many photos for the library forecast; the rest is extrapolated


def _queue_estimate(st: Any, c: Any, j: Any) -> None:
    """ORG-007: library-wide distribution from the embedding fast path (no VLM), run on the worker."""
    tc = (j.params or {}).get("task_config") or {}
    if tc.get("strategy") != "cascade":
        return
    s = c.execute(select(source).where(source.c.id == j.params["source_id"])).first()
    every = list(_source_assets(c, s.id))
    # photos with a result for this config and model count as they are (ORG-012): the worker reads only the rest
    # (ORG-016: a folder already analysed sat over 60 s while every photo was decoded and embedded again)
    known = _known_ids(c, j, [r.asset_id for r in every])
    rows = [r for r in every if r.asset_id not in known]
    if not rows:  # every photo known: nothing for the worker to read
        finish_estimate(st, c, j.id, {"counts": {}, "routed_to_vlm": 0, "n_embedded": 0, "total": len(every)})
        return
    step = max(1, len(rows) // ESTIMATE_CAP + (1 if len(rows) % ESTIMATE_CAP else 0)) if len(rows) > ESTIMATE_CAP else 1
    sample = rows[::step][:ESTIMATE_CAP]
    c.execute(
        insert(worker_task).values(
            id=uuid7(st.clock),
            kind="estimate",
            job_id=j.id,
            worker_id=s.worker_id,
            payload={
                "job_id": j.id,
                "root_alias": s.root_alias,
                "total": len(every),
                "task_config": tc,
                "items": [{"rel": r.rel_path, "content_hash": r.content_hash} for r in sample],
            },
        )
    )


def labels_for(c: Any, job_id: str, policy: Policy | None = None) -> dict[str, dict[str, Any]]:
    """asset_id -> final label for this job (human label > model decision; see labels.py)."""
    from .labels import labels_for as _labels_for

    return _labels_for(c, job_id, policy)


def lock_draft(c: Any, job_id: str) -> Any:
    """Lock the current draft, then its job, in the same order as approval and discard (ADR-0066).

    At READ COMMITTED a preceding reviewer may have replaced the plan while we waited. Only lock the job if
    it still refers to the locked row. On a mismatch follow the pointer again without holding a stale job lock.
    """
    waiting = select(job).where(job.c.id == job_id, job.c.status == "awaiting_approval")
    while True:
        pid = c.execute(waiting.with_only_columns(job.c.plan_id)).scalar()
        if not pid:
            return None
        status = c.execute(
            select(output_plan.c.status)
            .where(output_plan.c.id == pid, output_plan.c.job_id == job_id)
            .with_for_update()
        ).scalar()
        if status is None:
            return None
        current = c.execute(waiting.where(job.c.plan_id == pid).with_for_update()).first()
        if current is not None:
            return current if status == "draft" else None


def rebuild_draft_plan(st: Any, c: Any, job_id: str) -> str | None:
    """Review changes re-render the draft plan (no inference). Approved/applied plans are never touched."""
    j = lock_draft(c, job_id)
    if j is None:
        return None
    c.execute(output_action.delete().where(output_action.c.plan_id == j.plan_id))
    c.execute(update(output_plan).where(output_plan.c.id == j.plan_id).values(status="superseded"))
    build_plan(st, c, j, _source_assets(c, j.params["source_id"]))
    return str(c.execute(select(job.c.plan_id).where(job.c.id == job_id)).scalar())


def plan_items(c: Any, j: Any, rows: list[Any], labels: dict[str, dict[str, Any]] | None = None) -> list[PlanItem]:
    names = {cat["key"]: cat["zh-TW"] for cat in preset(j.params["preset"], j.params.get("categories"), c).categories}
    items = []
    for r in rows:
        lab = (labels or {}).get(r.asset_id)
        key = lab["category_key"] if lab else None
        items.append(
            PlanItem(
                r.asset_id,
                r.rel_path,
                r.content_hash,
                to_aware(r.taken_at, r.taken_at_offset_min),
                r.date_source,
                to_aware(r.mtime, r.mtime_offset_min),  # type: ignore[arg-type]
                category=names.get(key) if key else None,
                category_key=key,
            )
        )
    return items


def preset_template(c: Any, key: str) -> str | None:
    """An imported preset's own path template (its first output rule); built-ins use the planner's table."""
    from opagent_core.planner import PRESET_TEMPLATES

    if key in PRESET_TEMPLATES or key == "custom":
        return None
    rules = sorted(preset(key, None, c).output_rules, key=lambda r: r.priority)
    return rules[0].path_template if rules else None


def build_plan(st: Any, c: Any, j: Any, rows: list[Any]) -> None:
    params = j.params
    target = params["target"]
    try:
        check_rules(c, params["preset"], params.get("categories"))
    except HTTPException:
        if j.status != "running":
            raise  # a draft someone is reviewing: said to them, the draft stays
        # a rule stored by an older version: the job ends here instead of being asked for again and again
        return set_job_status(c, j.id, JobStatus.failed, clock=st.clock, error="TEMPLATE_INVALID")
    if j.status == "running":
        set_job_status(c, j.id, JobStatus.planning, clock=st.clock)
    labels = labels_for(c, j.id) if task_config_for(params["preset"], params.get("categories"), c) else None
    planned = assign_collisions(
        plan(
            plan_items(c, j, rows, labels),
            params["preset"],
            target.get("sub_path", "").strip("/"),
            template=preset_template(c, params["preset"]),
        ),
        case_insensitive=True,
    )
    pid = uuid7(st.clock)
    root_alias = c.execute(select(source.c.root_alias).where(source.c.id == params["source_id"])).scalar_one()
    c.execute(insert(output_plan).values(id=pid, job_id=j.id, status="draft", summary=summarize(planned)))
    if planned:
        c.execute(
            insert(output_action),
            [
                {
                    "id": uuid7(st.clock),
                    "plan_id": pid,
                    "seq": i,
                    "asset_id": a.asset_id,
                    "action": params.get("action") or "copy",
                    "src_alias": root_alias,
                    "src_rel": a.src_rel,
                    "dst_alias": target["root_alias"],
                    "dst_rel": a.dst_rel,
                    "src_hash": a.src_hash,
                    "date_source": a.date_source,
                    "conflict": a.conflict,
                }
                for i, a in enumerate(planned)
            ],
        )
    sidecars = set((params.get("advanced") or {}).get("sidecars") or [])
    if planned and sidecars:
        _plan_sidecars(st, c, pid, planned, rows, labels, root_alias, target, sidecars)
    if j.status != "awaiting_approval":  # a draft rendered again after an answer is not another piece of work (ACT-029)
        plan_op = f"{pid}:plan"
        ensure_operation(c, st.clock, plan_op, "output.plan", {"kind": "plan", "id": pid})
        set_op_status(c, st.clock, plan_op, "running")
        set_op_status(c, st.clock, plan_op, "succeeded")
    cnt = q.counters(c, j.id)
    counters = {**cnt, "total": cnt["total"] or len(planned), "planned": len(planned)}
    if j.status == "awaiting_approval":  # re-render after review changes: same status, new draft plan
        c.execute(update(job).where(job.c.id == j.id).values(plan_id=pid, counters=counters))
        return None
    set_job_status(c, j.id, JobStatus.awaiting_approval, clock=st.clock, plan_id=pid, counters=counters)
    return None


def active_job_for_source(c: Any, source_id: str) -> Any:
    return c.execute(
        select(job.c.id)
        .where(job.c.params["source_id"].astext == source_id, job.c.status.in_(ACTIVE_JOB), job.c.kind == "organize")
        .order_by(job.c.created_at)
    ).scalar()


def config_hash_for(tc: dict[str, Any]) -> str:
    return config_hash(tc)


def _p50(rng: list[float] | None, default: float) -> float:
    if not rng or len(rng) != 2:
        return default
    return float((rng[0] * rng[1]) ** 0.5)  # geometric middle of the [p10, p90] prior


def _known_ids(c: Any, j: Any, ids: list[str]) -> set[str]:
    """The photos among ``ids`` that already have a result for this job's config and model."""
    tc, fp = (j.params or {}).get("task_config"), (j.params or {}).get("fingerprint")
    if not tc or not fp or not ids:
        return set()
    return {
        r[0]
        for r in c.execute(
            select(result.c.asset_id).where(
                result.c.asset_id == any_(cast(ids, ARRAY(Text))),
                result.c.task_config_hash == config_hash(tc),
                result.c.model_fingerprint == fp,
            )
        )
    }


def _known_categories(c: Any, j: Any) -> dict[str, int]:
    """Per category, the photos of the source that already have a result for this job's config and model."""

    tc, fp = (j.params or {}).get("task_config"), (j.params or {}).get("fingerprint")
    if not tc or not fp:
        return {}
    ids = [r.asset_id for r in _source_assets(c, j.params["source_id"])]
    cat = func.coalesce(result.c.category, "other")
    rows = c.execute(
        select(cat, func.count())
        .where(
            result.c.asset_id == any_(cast(ids, ARRAY(Text))),
            result.c.task_config_hash == config_hash(tc),
            result.c.model_fingerprint == fp,
        )
        .group_by(cat)
    ).all()
    return {str(k): int(v) for k, v in rows}


def finish_estimate(st: Any, c: Any, job_id: str, res: dict[str, Any]) -> None:
    """Scale the embedded sample to the whole library (largest remainder keeps the sum exact) and attach a
    p50 duration from throughput priors (06 §5.9 basis=prior until perf_observation exists)."""
    from opagent_registry.loader import load_registry

    j = c.execute(select(job).where(job.c.id == job_id)).first()
    if j is None:
        return
    total, n = int(res.get("total", 0)), max(1, int(res.get("n_embedded", 0)))
    counts: dict[str, int] = res.get("counts") or {}
    # photos this run will take from the cache (same config and model) count as they are (ORG-012): the fast path
    # alone said 「其他 73，人物 0」 for a folder whose photos were all already 人物
    known = _known_categories(c, j)
    rest = max(0, total - sum(known.values()))
    exact = {k: v * rest / n for k, v in counts.items()}
    dist = {k: int(v) for k, v in exact.items()}
    for k in sorted(exact, key=lambda k: -(exact[k] - dist[k]))[: rest - sum(dist.values())]:
        dist[k] += 1
    for k, v in known.items():
        dist[k] = dist.get(k, 0) + v
    routed = round(int(res.get("routed_to_vlm", 0)) * rest / n)
    reg = load_registry()
    emb = reg.models.get("siglip2-so400m-384")
    vlm = reg.models.get("qwen3-vl-8b-instruct")
    embed_rate = _p50(
        ((emb.spec.variants[0].perf_prior or {}).get("items_per_s") or {}).get("embed") if emb else None, 40.0
    )
    vlm_rate = _p50(
        ((vlm.spec.variants[0].perf_prior or {}).get("items_per_s") or {}).get("fused") if vlm else None, 1.0
    )
    p50 = total / embed_rate + routed / vlm_rate
    est = {
        "total": total,
        "distribution": dist,
        "routed_to_vlm": routed,
        "basis": {
            "method": "embedding_fast_path",
            "sample": int(j.params.get("k", 10)),
            "embedded": n,
            "known": sum(known.values()),
        },
        "time": {"p50_s": round(p50, 1), "basis": "prior"},
    }
    c.execute(update(job).where(job.c.id == job_id).values(params={**j.params, "estimate": est}))


def start_label_job(
    st: Any, asset_ids: list[str], *, only_unlabeled: bool, priority: str, origin: dict[str, Any]
) -> dict[str, Any]:
    """A labelling-only job over given photos (05 §3.3 run_labeling_job): results and reviews, never a plan or a
    file action — it ends ``completed`` once every item is labelled (dry-run by construction)."""
    with st.engine.begin() as c:
        return start_label_job_in(st, c, asset_ids, only_unlabeled=only_unlabeled, priority=priority, origin=origin)


def start_label_job_in(
    st: Any, c: Any, asset_ids: list[str], *, only_unlabeled: bool, priority: str, origin: dict[str, Any]
) -> dict[str, Any]:

    from opagent_db.schema import result

    from .operations import ensure_operation

    tc = task_config_for("by-content-12", None, c)
    assert tc is not None
    rows = c.execute(
        select(
            asset_location.c.asset_id,
            asset_location.c.rel_path,
            source.c.root_alias,
            source.c.sub_path,
            source.c.worker_id,
        )
        .join(source, source.c.id == asset_location.c.source_id)
        .where(asset_location.c.asset_id == any_(cast(asset_ids, ARRAY(Text))), asset_location.c.missing.is_(False))
        .order_by(asset_location.c.asset_id, asset_location.c.rel_path)
    ).all()
    first: dict[str, Any] = {}
    for r in rows:
        first.setdefault(r.asset_id, r)
    if only_unlabeled:
        done = {
            a
            for (a,) in c.execute(
                select(result.c.asset_id).where(result.c.asset_id == any_(cast(list(first), ARRAY(Text))))
            )
        }
        first = {a: r for a, r in first.items() if a not in done}
    picked = [first[a] for a in asset_ids if a in first]
    wid = picked[0].worker_id if picked else None
    fp = worker_fingerprint(c, wid, tc["task_type"])
    jid = uuid7(st.clock)
    c.execute(
        insert(job).values(
            id=jid,
            workspace_id="default",
            kind="label",
            status=JobStatus.queued.value,
            mode="dry_run",
            params={
                **origin,
                "preset": "by-content-12",
                "priority": priority,
                "worker_id": wid,
                "task_config": tc,
                "fingerprint": fp,
            },
        )
    )
    ensure_operation(c, st.clock, jid, "job.label", {"kind": "job", "id": jid})
    set_job_status(c, jid, JobStatus.running, clock=st.clock)
    n = q.create_label_items(
        c,
        st.clock,
        jid,
        [
            (
                r.asset_id,
                r.root_alias,
                r.rel_path,  # already relative to the root (MCP-TOOL-028)
            )
            for r in picked
        ],
        tc,
        fp,
    )
    maybe_finish(st, c, jid)
    status = c.execute(select(job.c.status).where(job.c.id == jid)).scalar_one()
    return {
        "job_id": jid,
        "status": status,
        "estimated_items": n["total"],
        "cached_items": n["cached"],
        "estimate": {"items": n["total"] - n["cached"]},
    }
