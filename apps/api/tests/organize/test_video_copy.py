"""Copy-only video plans. All fixtures use a private PostgreSQL instance and invented media."""

import io
import json
import os
from pathlib import Path

import blake3
import pytest
from opagent_db.schema import job, output_action, output_plan
from opagent_testing.mcp_harness import M
from PIL import Image
from sqlalchemy import insert, inspect
from sqlalchemy.exc import IntegrityError

pytestmark = pytest.mark.integration


@pytest.fixture
def app(embedded_pg, tmp_path):
    lib = M(embedded_pg.dsn, tmp_path)
    try:
        yield lib
    finally:
        lib.client.close()
        lib.eng.dispose()
        lib.client.app.state.opa.engine.dispose()


@pytest.mark.tc("VID-COPY-001")
def test_video_action_snapshot_is_copy_only_and_survives_removal_from_the_live_index(app):
    inspector = inspect(app.eng)
    assert "file_identity" in {col["name"] for col in inspector.get_columns("video")}
    columns = {col["name"]: col for col in inspector.get_columns("output_action")}
    assert "video_ref" in columns and columns["asset_id"]["nullable"]
    photo = app.add("a.jpg")
    with app.eng.begin() as c:
        c.execute(
            insert(job).values(id="j", workspace_id="default", kind="organize", status="awaiting_approval", params={})
        )
        c.execute(insert(output_plan).values(id="p", job_id="j", status="draft", summary={}))
        values = {
            "plan_id": "p",
            "seq": 0,
            "asset_id": None,
            "video_ref": "v",
            "action": "copy",
            "src_alias": "photos",
            "src_rel": "a.mp4",
            "dst_alias": "sorted",
            "dst_rel": "trip/a.mp4",
            "src_hash": "f" * 64,
            "payload": {
                "media_kind": "video",
                "video_id": "v",
                "source_id": app.src,
                "generation": "g",
                "file_identity": "a" * 64,
                "size_bytes": 800,
                "mtime_ns": 23,
                "at_ms": 3600,
                "frame_hash": "d" * 64,
            },
        }
        for edit in (
            {"asset_id": photo},
            {"action": "move"},
            {"action": "trash"},
            {"video_ref": None},
            {"video_ref": "different"},
            {"payload": None},
            {"payload": {}},
            {"payload": {**values["payload"], "media_kind": "photo"}},
            {"payload": {**values["payload"], "size_bytes": -1}},
        ):
            with pytest.raises(IntegrityError), c.begin_nested():
                c.execute(insert(output_action).values(**{**values, **edit}, id="invalid"))
        c.execute(insert(output_action).values(**values, id="video"))
        c.execute(
            insert(output_action).values(
                **{**values, "video_ref": None, "asset_id": photo, "payload": None}, id="still"
            )
        )
    assert app.sql("select count(*) from video").scalar() == 0
    assert app.sql("select count(*) from asset").scalar() == 1
    assert app.sql("select count(*) from output_action").scalar() == 2


VID = "90000000-0000-4000-8000-000000000011"
GEN = "90000000-0000-4000-8000-000000000012"
WBASE = "/worker-api/v1"
API = "/api/v1/videos"
DRAFT = f"{API}/copy-drafts"
PREP = "video_copy_prepare"


def register(m, wid="w1", boot="boot", enabled=True, writable=True):
    res = m.client.post(
        WBASE + "/register",
        json={
            "worker_id": wid,
            "boot_id": boot,
            "video_copy_v1": enabled,
            "output_replay": True,
            "roots": [
                {"alias": "photos", "mode": "ro"},
                {"alias": "inbox", "mode": "rw"},
                {"alias": "sorted", "mode": "rw" if writable else "ro"},
            ],
        },
    )
    assert res.status_code == 200, res.text


def install_frame(m, data):
    h = blake3.blake3(data).hexdigest()
    f = m.thumbs / h[:2] / f"{h}.video.webp"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)
    return h


@pytest.fixture
def movie(app):
    register(app)
    buf = io.BytesIO()
    Image.new("RGB", (46, 25), "green").save(buf, "WEBP")
    app.frame_hash = install_frame(app, buf.getvalue())
    app.sql(
        "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,created_at,created_source,"
        "duration_ms,frames_ms,generation,file_identity) "
        "values(:id,:s,'旅程/看海.mov','看海.mov',8192,'2025-06-01T02:03:04+08:00',"
        "'2024-03-01T00:03:04+08:00','container',2870,ARRAY[900],:g,:f)",
        id=VID,
        s=app.src,
        g=GEN,
        f="a" * 64,
    )
    app.sql("insert into video_frame(video_id,at_ms,content_hash) values(:v,900,:h)", v=VID, h=app.frame_hash)
    return app


@pytest.mark.tc("VID-COPY-003")
def test_local_result_exposes_revision_but_never_file_identity(movie):
    m = movie
    row = m.client.get(API, headers=m.ui).json()["items"][0]
    assert row.get("worker_id") == "w1" and row.get("generation") == GEN and row.get("copy_ready") is True
    assert "file_identity" not in row and "a" * 64 not in str(row)
    m.sql("update video set file_identity=null")
    assert m.client.get(API, headers=m.ui).json()["items"][0]["copy_ready"] is False
    m.sql("update video set file_identity=:h, frames_ms='{}'", h="a" * 64)
    assert m.client.get(API, headers=m.ui).json()["items"][0]["copy_ready"] is False


@pytest.mark.tc("VID-COPY-004")
def test_plan_frame_url_pins_index_generation_and_verifies_the_cached_bytes(movie):
    m = movie
    url = f"{API}/{VID}/frames/900"
    good = {"generation": GEN, "frame_hash": m.frame_hash}
    assert m.client.get(url, params=good, headers=m.ui).status_code == 200
    for bad in (
        {"generation": GEN},
        {"frame_hash": m.frame_hash},
        {**good, "generation": "new"},
        {**good, "frame_hash": "e" * 64},
    ):
        assert m.client.get(url, params=bad, headers=m.ui).status_code == 404
    f = m.thumbs / m.frame_hash[:2] / f"{m.frame_hash}.video.webp"
    Image.new("RGB", (46, 25), "red").save(f, "WEBP")
    assert m.client.get(url, params=good, headers=m.ui).status_code == 404


def request_body(**changes):
    return {
        "target": {"root_alias": "sorted", "sub_path": "精選"},
        "items": [{"video_id": VID, "generation": GEN, "at_ms": 900}],
        "layout": "by-date",
        **changes,
    }


def start(m, body=None):
    r = m.client.post(DRAFT, headers=m.ui, json=body or request_body())
    assert r.status_code == 202, r.text
    return r.json()["operation_id"]


def status(m, oid):
    r = m.client.get(f"{DRAFT}/{oid}", headers=m.ui)
    assert r.status_code == 200, r.text
    return r.json()


def lease(m, kind=PREP):
    r = m.client.post(f"{WBASE}/lease", json={"worker_id": "w1", "boot_id": "boot", "only_kinds": [kind]})
    assert r.status_code == 200, r.text
    return r.json()


def proof(m, **changes):
    return {
        "video_id": VID,
        "generation": GEN,
        "src_hash": "1" * 64,
        "size_bytes": 8192,
        "mtime_ns": 1748714584000000123,
        "file_identity": "a" * 64,
        "at_ms": 900,
        "frame_hash": m.frame_hash,
        **changes,
    }


def finish(m, task, result=None, ok=True):
    r = m.client.post(
        f"{WBASE}/tasks/{task['id']}/complete",
        json={"ok": ok, "result": result if result is not None else {"status": "done", "items": [proof(m)]}},
    )
    assert r.status_code == 200, r.text
    return r.json()["status"]


def check_problem(res, http, code):
    assert res.status_code == http, res.text
    assert res.json().get("detail", res.json())["code"] == code, res.text


def no_draft(m):
    assert m.sql("select count(*) from worker_task where kind in ('apply','undo')").scalar() == 0
    assert m.sql("select count(*) from job").scalar() == 0
    assert m.sql("select count(*) from output_plan").scalar() == 0
    assert m.sql("select count(*) from output_action").scalar() == 0


@pytest.mark.tc("VID-COPY-005")
def test_requests_are_desktop_only_and_never_take_client_paths_hashes_or_modes(movie):
    m = movie
    for headers in ({}, {**m.ui, "Authorization": "Bearer opagent_pat_test"}):
        assert m.client.post(DRAFT, json=request_body(), headers=headers).status_code == 403
    m.client.app.state.opa.multi_user = True
    assert m.client.post(DRAFT, json=request_body(), headers=m.ui).status_code == 403
    m.client.app.state.opa.multi_user = False
    [obj] = request_body()["items"]
    for changes in (
        {"items": []},
        {"items": [obj] * 21},
        {"items": [obj, obj]},
        {"items": [{**obj, "at_ms": True}]},
        {"items": [{**obj, "src_hash": "1" * 64}]},
        {"items": [{**obj, "rel": "elsewhere"}]},
        {"action": "move"},
        {"layout": "by-location"},
        *(
            {"target": {"root_alias": "sorted", "sub_path": bad}}
            for bad in ("../escape", "/x", "D:/", "a\\b", "foo//bar", "name.")
        ),
    ):
        res = m.client.post(DRAFT, json=request_body(**changes), headers=m.ui)
        assert res.status_code == 422, (changes, res.text)
    assert not m.sql("select id from worker_task where kind=:k", k=PREP).all()
    no_draft(m)


@pytest.mark.tc("VID-COPY-006")
@pytest.mark.parametrize(
    "issue,code",
    [
        ("generation", "VIDEO_SOURCE_CHANGED"),
        ("identity", "VIDEO_SOURCE_CHANGED"),
        ("gone", "VIDEO_SOURCE_UNAVAILABLE"),
        ("frame", "VIDEO_PREVIEW_UNAVAILABLE"),
        ("readonly", "TARGET_NOT_WRITABLE"),
        ("offline", "WORKER_OFFLINE"),
        ("legacy", "VIDEO_COPY_UNSUPPORTED"),
        ("subpath", "VIDEO_SOURCE_CHANGED"),
        ("other", "MULTIPLE_WORKERS"),
    ],
)
def test_preparation_needs_valid_local_sources_and_destination(movie, issue, code):
    m = movie
    body = request_body()
    if issue == "generation":
        body["items"][0]["generation"] = "new"
    elif issue == "identity":
        m.sql("update video set file_identity=null")
    elif issue == "gone":
        m.sql("delete from video")
    elif issue == "frame":
        m.sql("delete from video_frame")
    elif issue == "readonly":
        body["target"]["root_alias"] = "photos"
    elif issue == "offline":
        m.sql("update worker set last_heartbeat_at=now()-interval '1 hour'")
    elif issue == "legacy":
        register(m, enabled=False)
    elif issue == "subpath":
        m.sql("update source set sub_path='other'")
    else:
        register(m, "w2")
        m.sql("update source set worker_id='w2' where id=:s", s=m.inbox)
        m.sql(
            "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,frames_ms,generation,file_identity) "
            "select 'two',:s,'b.mov','b.mov',size_bytes,modified_at,frames_ms,generation,file_identity from video",
            s=m.inbox,
        )
        m.sql("insert into video_frame(video_id,at_ms,content_hash) select 'two',at_ms,content_hash from video_frame")
        body["items"].append({**body["items"][0], "video_id": "two"})
    check_problem(m.client.post(DRAFT, headers=m.ui, json=body), 409, code)
    assert not m.sql("select id from worker_task where kind=:k", k=PREP).all()
    no_draft(m)


@pytest.mark.tc("VID-COPY-007")
def test_preparation_is_immutable_has_progress_and_only_dispatches_to_the_owner(movie):
    m = movie
    oid = start(m)
    pending = status(m, oid)
    assert pending == {"status": "pending", "done": 0, "total": 8192, "unit": "bytes", "plan_id": None, "error": None}
    assert m.client.get(f"{DRAFT}/{oid}").status_code == 403
    assert m.client.get(f"{DRAFT}/unrelated", headers=m.ui).status_code == 404
    task = lease(m)
    assert task["id"].startswith(oid + "~")
    payload = task["payload"]
    assert payload["local_only"] is True and payload["video_copy"] is True and payload["boot_id"] == "boot"
    assert payload["items"] == [
        {
            "video_id": VID,
            "generation": GEN,
            "root_alias": "photos",
            "sub_path": "",
            "rel": "旅程/看海.mov",
            "size_bytes": 8192,
            "modified_at": "2025-06-01T02:03:04+08:00",
            "file_identity": "a" * 64,
            "at_ms": 900,
            "frame_hash": m.frame_hash,
        }
    ]
    r = m.client.post(
        f"{WBASE}/tasks/{task['id']}/progress", json={"progress": {"done": 1024, "total": 8192, "unit": "bytes"}}
    )
    assert r.json()["status"] == "ok"
    running = status(m, oid)
    assert running == {**pending, "status": "running", "done": 1024}
    no_draft(m)


PLAN = "/api/v1/output-plans"
SNAPSHOT = {"video_id": VID, "generation": GEN, "at_ms": 900, "size_bytes": 8192}


def drafted(m, body=None):
    oid = start(m, body)
    assert finish(m, lease(m)) == "ok"
    done = status(m, oid)
    assert done["status"] == "done" and done["error"] is None and done["plan_id"], done
    return done["plan_id"]


@pytest.mark.tc("VID-COPY-008")
def test_a_verified_selection_becomes_a_copy_only_draft_that_hides_file_identity(movie):
    m = movie
    pid = drafted(m)
    res = m.client.get(f"{PLAN}/{pid}", headers=m.ui)
    assert res.status_code == 200, res.text
    plan = res.json()
    assert plan["status"] == "draft" and plan["origin"] == "video" and plan["discarded"] is False
    assert plan["summary"] == {"kind": "video-copy", "copy": 1, "folders": 1, "total": 1}
    [act] = plan["actions"]
    assert act["asset_id"] is None and act["action"] == "copy" and act["status"] == "planned"
    assert (act["src_alias"], act["src_rel"]) == ("photos", "旅程/看海.mov")
    # The container's creation month in its own offset, not the restore date of the file.
    assert (act["dst_alias"], act["dst_rel"]) == ("sorted", "精選/2024/03/看海.mov")
    assert act["video"] == {**SNAPSHOT, "frame_hash": m.frame_hash}
    assert "payload" not in act and "src_hash" not in act
    for secret in ("a" * 64, "1" * 64, "file_identity", "mtime_ns"):
        assert secret not in res.text
    assert plan["output_space"][0]["required_bytes"] == 8192
    assert m.sql("select status from job").scalar() == "awaiting_approval"
    stored = m.sql("select video_ref, src_hash, payload from output_action").one()
    assert stored.video_ref == VID and stored.src_hash == "1" * 64
    assert stored.payload["file_identity"] == "a" * 64 and stored.payload["mtime_ns"] == 1748714584000000123


@pytest.mark.tc("VID-COPY-009")
@pytest.mark.parametrize("issue", ["frame", "identity", "size", "extra", "none", "hash", "reindexed", "worker"])
def test_a_report_that_differs_from_the_selection_never_becomes_a_draft(movie, issue):
    m = movie
    oid = start(m)
    task = lease(m)
    result = {"status": "done", "items": [proof(m)]}
    code = "VIDEO_SOURCE_CHANGED"
    if issue == "frame":
        result["items"] = [proof(m, frame_hash="e" * 64)]
    elif issue == "identity":
        result["items"] = [proof(m, file_identity="b" * 64)]
    elif issue == "size":
        result["items"] = [proof(m, size_bytes=8193)]
    elif issue == "extra":
        result["items"] = [proof(m), proof(m, video_id="other")]
    elif issue == "none":
        result["items"] = []
    elif issue == "hash":
        result["items"] = [proof(m, src_hash="not a hash")]
    elif issue == "reindexed":
        m.sql("update video set generation='later'")
    else:
        result, code = {"status": "failed", "error": "VIDEO_PREVIEW_UNAVAILABLE"}, "VIDEO_PREVIEW_UNAVAILABLE"
    finish(m, task, result)
    assert status(m, oid) == {
        "status": "failed",
        "done": 0,
        "total": 8192,
        "unit": "bytes",
        "plan_id": None,
        "error": code,
    }
    no_draft(m)


@pytest.mark.tc("VID-COPY-010")
def test_layouts_keep_same_named_clips_apart(movie):
    m = movie
    m.sql(
        "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,frames_ms,generation,file_identity) "
        "values('90000000-0000-4000-8000-000000000021',:s,'另一趟/看海.mov','看海.mov',100,"
        "'2025-06-01T23:30:00-05:00','{900}',:g,:f)",
        s=m.src,
        g=GEN,
        f="c" * 64,
    )
    two = "90000000-0000-4000-8000-000000000021"
    m.sql("insert into video_frame(video_id,at_ms,content_hash) values(:v,900,:h)", v=two, h=m.frame_hash)
    body = request_body(layout="flat", target={"root_alias": "sorted", "sub_path": ""})
    body["items"].append({"video_id": two, "generation": GEN, "at_ms": 900})
    oid = start(m, body)
    assert status(m, oid)["total"] == 8292
    extra = proof(m, video_id=two, file_identity="c" * 64, size_bytes=100, src_hash="2" * 64)
    finish(m, lease(m), {"status": "done", "items": [extra, proof(m)]})
    plan = m.client.get(f"{PLAN}/{status(m, oid)['plan_id']}", headers=m.ui).json()
    assert [a["dst_rel"] for a in plan["actions"]] == ["看海.mov", "看海 (2).mov"]
    assert plan["summary"] == {"kind": "video-copy", "copy": 2, "folders": 1, "total": 2}
    body["layout"] = "by-date"
    m.sql("update video set created_at=null, created_source=null")
    plan = m.client.get(f"{PLAN}/{drafted_pair(m, body, extra)}", headers=m.ui).json()
    # Without a container date the file's own modified date is used, in the offset the source reported.
    assert [a["dst_rel"] for a in plan["actions"]] == ["2025/06/看海.mov", "2025/06/看海 (2).mov"]


def drafted_pair(m, body, extra):
    oid = start(m, body)
    finish(m, lease(m), {"status": "done", "items": [proof(m), extra]})
    return status(m, oid)["plan_id"]


@pytest.mark.tc("VID-COPY-011")
def test_approval_and_undo_stay_on_the_same_local_worker_with_the_verified_snapshot(movie):
    m = movie
    pid = drafted(m)
    for headers in ({}, {**m.ui, "Authorization": "Bearer opagent_pat_test"}):
        assert m.client.post(f"{PLAN}/{pid}/approve", headers=headers).status_code == 403
    m.client.app.state.opa.multi_user = True
    assert m.client.post(f"{PLAN}/{pid}/approve", headers=m.ui).status_code == 403
    m.client.app.state.opa.multi_user = False
    assert m.sql("select count(*) from worker_task where kind='apply'").scalar() == 0
    res = m.client.post(f"{PLAN}/{pid}/approve", headers=m.ui)
    assert res.status_code == 200 and res.json()["status"] == "applying", res.text
    assert "a" * 64 not in res.text
    task = lease(m, "apply")
    [op] = m.sql("select subject from operation where type='output.apply'").scalars()
    assert op["media"] == "video"  # the progress card says what is being copied (ACT-UI-034)
    p = task["payload"]
    assert p["video_copy"] is True and p["local_only"] is True and p["plan_id"] == pid and not p["move_confirmed"]
    [act] = p["actions"]
    assert act["op"] == "copy" and act["src_hash"] == "1" * 64 and act["dst_rel"] == "精選/2024/03/看海.mov"
    assert act["payload"] == {
        "media_kind": "video",
        "video_id": VID,
        "generation": GEN,
        "file_identity": "a" * 64,
        "size_bytes": 8192,
        "mtime_ns": 1748714584000000123,
        "at_ms": 900,
        "frame_hash": m.frame_hash,
    }
    m.sql("delete from video")  # a later rescan may drop the clip: history and undo do not depend on the index
    done = {"results": [{"action_id": act["action_id"], "status": "done", "dst_rel": act["dst_rel"]}]}
    assert finish(m, task, done) == "ok"
    plan = m.client.get(f"{PLAN}/{pid}", headers=m.ui).json()
    assert (
        plan["status"] == "applied" and plan["outcome"]["done"] == 1 and plan["actions"][0]["video"]["video_id"] == VID
    )
    assert m.client.post(f"{PLAN}/{pid}/undo", headers={}).status_code == 403
    res = m.client.post(f"{PLAN}/{pid}/undo", headers=m.ui)
    assert res.status_code == 200 and res.json()["status"] == "undoing", res.text
    undo = lease(m, "undo")["payload"]
    assert undo["video_copy"] is True and undo["local_only"] is True and undo["action_ids"] == [act["action_id"]]
    assert "actions" not in undo


@pytest.mark.tc("VID-COPY-012")
def test_stopping_before_the_worker_starts_leaves_nothing_to_lease(movie):
    m = movie
    oid = start(m)
    assert m.client.post(f"/api/v1/operations/{oid}/cancel").status_code == 403
    res = m.client.post(f"/api/v1/operations/{oid}/cancel", headers=m.ui)
    assert res.status_code == 200, res.text
    assert status(m, oid)["status"] == "cancelled"
    idle = m.client.post(
        f"{WBASE}/lease", json={"worker_id": "w1", "boot_id": "boot", "only_kinds": [PREP], "wait_s": 0}
    )
    assert idle.status_code == 204, idle.text
    held = start(m)
    task = lease(m)
    assert m.client.post(f"/api/v1/operations/{held}/cancel", headers=m.ui).status_code == 200
    assert status(m, held)["status"] == "running"  # the Worker confirms when it has stopped reading
    r = m.client.post(
        f"{WBASE}/tasks/{task['id']}/progress", json={"progress": {"done": 9, "total": 8192, "unit": "bytes"}}
    )
    assert r.json()["control"] == "cancel"
    finish(m, task, {"status": "cancelled"})
    assert status(m, held)["status"] == "cancelled"
    no_draft(m)


@pytest.mark.tc("VID-COPY-013")
def test_a_token_can_neither_read_nor_request_a_video_draft(movie):
    """回歸：獨立審查指出 MCP 工具與核准申請沒有本機限制。"""
    m = movie
    pid = drafted(m)
    m.settings(allow_apply_requests=True)
    pat = m.token(["organize:propose", "photos:read"])
    m.sql("update mcp_token set scopes=array_append(scopes,'organize:apply')")
    for tool in ("get_organize_plan", "apply_organize", "undo_organize"):
        result = m.call(pat, tool, {"plan_id": pid})["result"]
        assert result.get("isError") and result["structuredContent"]["code"] == "NOT_FOUND", (tool, result)
        assert "看海" not in str(result)
    assert m.sql("select count(*) from approval").scalar_one() == 0
    assert m.sql("select count(*) from worker_task where kind in ('apply','undo')").scalar() == 0


@pytest.mark.tc("VID-COPY-014")
def test_undo_of_a_plan_that_copied_nothing_closes_without_a_worker(movie):
    """回歸：全部因內容相同而略過時，復原派出空清單，Worker 拒絕後計畫永遠停在復原中。"""
    m = movie
    pid = drafted(m)
    assert m.client.post(f"{PLAN}/{pid}/approve", headers=m.ui).status_code == 200
    task = lease(m, "apply")
    aid = task["payload"]["actions"][0]["action_id"]
    finish(m, task, {"results": [{"action_id": aid, "status": "skipped", "conflict": "exists_same"}]})
    plan = m.client.get(f"{PLAN}/{pid}", headers=m.ui).json()
    assert plan["status"] == "applied" and plan["outcome"]["same_skipped"] == 1
    res = m.client.post(f"{PLAN}/{pid}/undo", headers=m.ui)
    assert res.status_code == 409 and res.json().get("detail", res.json())["code"] == "NOTHING_TO_UNDO", res.text
    assert m.sql("select status from output_plan").scalar() == "applied"
    assert m.sql("select count(*) from worker_task where kind='undo'").scalar() == 0


@pytest.mark.tc("VID-COPY-015")
def test_a_pause_that_races_the_final_report_never_makes_a_second_draft(movie):
    """回歸：暫停後 Worker 才回報完成，操作停在暫停、草稿被藏起來，繼續後又多一份草稿。"""
    m = movie
    oid = start(m)
    task = lease(m)
    assert m.client.post(f"/api/v1/operations/{oid}/pause", headers=m.ui).status_code == 200
    assert status(m, oid)["status"] == "running"  # held: the Worker confirms
    finish(m, task)
    paused = status(m, oid)
    assert paused["status"] == "paused" and paused["plan_id"] is None
    no_draft(m)
    assert m.client.post(f"/api/v1/operations/{oid}/resume", headers=m.ui).status_code == 200
    assert status(m, oid)["status"] == "pending"
    finish(m, lease(m))
    done = status(m, oid)
    assert done["status"] == "done" and done["plan_id"]
    assert m.sql("select count(*) from output_plan").scalar() == 1
    waiting = start(m)
    assert m.client.post(f"/api/v1/operations/{waiting}/pause", headers=m.ui).status_code == 200
    assert status(m, waiting)["status"] == "paused"
    idle = m.client.post(
        f"{WBASE}/lease", json={"worker_id": "w1", "boot_id": "boot", "only_kinds": [PREP], "wait_s": 0}
    )
    assert idle.status_code == 204, idle.text


@pytest.mark.tc("VID-COPY-016")
def test_stopping_after_the_lease_was_lost_does_not_wait_for_a_worker(movie):
    """回歸：租約過期被回收後按停止，操作停在「停止中」而任務仍可被領取。"""
    m = movie
    oid = start(m)
    lease(m)
    m.sql("update worker_task set status='pending', lease_expires_at=null where id=:i", i=oid)
    assert m.client.post(f"/api/v1/operations/{oid}/cancel", headers=m.ui).status_code == 200
    assert status(m, oid)["status"] == "cancelled"
    idle = m.client.post(
        f"{WBASE}/lease", json={"worker_id": "w1", "boot_id": "boot", "only_kinds": [PREP], "wait_s": 0}
    )
    assert idle.status_code == 204, idle.text


GOLDEN = Path(__file__).resolve().parents[4] / "fixtures" / "golden" / "video-copy" / "responses.json"


def _stable(value, ids):
    """The response as sent, with the values that differ per run replaced by stable ones of the same type."""
    if isinstance(value, dict):
        return {k: 47_151_341_568 if k == "free_bytes" else _stable(v, ids) for k, v in value.items()}
    if isinstance(value, list):
        return [_stable(v, ids) for v in value]
    return ids.get(value, value) if isinstance(value, str) else value


@pytest.mark.tc("VID-COPY-017")
def test_the_pages_tests_use_what_the_api_really_sends(movie):
    """回歸（影片對抗審查）：頁面測試自己編了 summary.total，API 沒有送，影片計畫永遠不能核准。

    The browser tests read this golden file. It is compared here with real responses, so neither side can invent a
    field. After an intended change of the API: OPAGENT_UPDATE_GOLDEN=1, then review the diff.
    """
    m = movie
    oid = start(m)
    seen = {"clip": m.client.get(API, headers=m.ui).json(), "preparing": status(m, oid)}
    task = lease(m)
    finish(m, task)
    seen["prepared"] = status(m, oid)
    pid = seen["prepared"]["plan_id"]
    draft = seen["draft"] = m.client.get(f"{PLAN}/{pid}", headers=m.ui).json()
    assert draft["summary"]["total"] == draft["summary"]["copy"] == len(draft["actions"])
    assert m.client.post(f"{PLAN}/{pid}/approve", headers=m.ui).status_code == 200
    act = draft["actions"][0]
    finish(m, lease(m, "apply"), {"results": [{"action_id": act["id"], "status": "done", "dst_rel": act["dst_rel"]}]})
    seen["applied"] = m.client.get(f"{PLAN}/{pid}", headers=m.ui).json()
    ids = {pid: "plan-1", draft["job_id"]: "job-1", act["id"]: "action-1", m.src: "source-1", m.frame_hash: "c" * 64}
    # two clips: one gets a suffix and one is there already; then two that were stopped after the first
    body, proofs = pair(m)
    found = [
        {"dst_rel": "精選/看海 (1).mov", "conflict": "name_collision"},
        {"dst_rel": "精選/爬山.mov", "conflict": "exists_same"},
    ]
    for name, report in (("foreseen", {"destinations": found}), ("stopped", {})):
        oid = start(m, body)
        finish(m, lease(m), {"status": "done", "items": proofs, **report})
        url = f"{PLAN}/{status(m, oid)['plan_id']}"
        if name == "stopped":
            m.client.post(f"{url}/approve", headers=m.ui)
            task = lease(m, "apply")
            aid = task["payload"]["actions"][0]["action_id"]
            row = {"action_id": aid, "status": "done", "dst_rel": "精選/看海.mov"}
            finish(m, task, {"status": "partially_applied", "results": [row]})
        plan = seen[name] = m.client.get(url, headers=m.ui).json()
        ids |= {plan["id"]: name, plan["job_id"]: f"job-{name}"}
        ids |= {a["id"]: f"{name}-{n}" for n, a in enumerate(plan["actions"])}
    real = _stable(seen, ids)
    if os.environ.get("OPAGENT_UPDATE_GOLDEN") == "1":
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(real, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    assert json.loads(GOLDEN.read_text(encoding="utf-8")) == real


def pair(m):
    """A second clip, in the same folder of the source."""
    two = "90000000-0000-4000-8000-000000000021"
    m.sql(
        "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,frames_ms,generation,file_identity) "
        "values(:v,:s,'旅程/爬山.mov','爬山.mov',100,'2025-06-01T23:30:00-05:00','{900}',:g,:f)",
        v=two,
        s=m.src,
        g=GEN,
        f="c" * 64,
    )
    m.sql("insert into video_frame(video_id,at_ms,content_hash) values(:v,900,:h)", v=two, h=m.frame_hash)
    body = request_body(layout="flat")
    body["items"].append({"video_id": two, "generation": GEN, "at_ms": 900})
    return body, [proof(m), proof(m, video_id=two, file_identity="c" * 64, size_bytes=100, src_hash="2" * 64)]


@pytest.mark.tc("VID-COPY-018")
def test_the_draft_says_beforehand_what_will_be_renamed_or_skipped(movie):
    m = movie
    body, proofs = pair(m)
    oid = start(m, body)
    task = lease(m)
    assert task["payload"]["destinations"] == ["精選/看海.mov", "精選/爬山.mov"]
    found = [
        {"dst_rel": "精選/看海 (3).mov", "conflict": "name_collision"},
        {"dst_rel": "精選/爬山.mov", "conflict": "exists_same"},
    ]
    finish(m, task, {"status": "done", "items": proofs, "destinations": found})
    plan = m.client.get(f"{PLAN}/{status(m, oid)['plan_id']}", headers=m.ui).json()
    assert [(a["dst_rel"], a["conflict"]) for a in plan["actions"]] == [
        ("精選/看海 (3).mov", "name_collision"),
        ("精選/爬山.mov", "exists_same"),
    ]
    assert plan["summary"] == {"kind": "video-copy", "copy": 1, "same": 1, "folders": 1, "total": 2}
    # a name nobody asked for is not taken from the Worker
    for bad in ("精選/other.mov", "看海.mov", "精選/看海 (x).mov", "../看海 (1).mov", None, 5):
        oid = start(m, body)
        report = [{"dst_rel": bad, "conflict": "name_collision"}, {"dst_rel": "精選/爬山.mov", "conflict": "strange"}]
        finish(m, lease(m), {"status": "done", "items": proofs, "destinations": report})
        plan = m.client.get(f"{PLAN}/{status(m, oid)['plan_id']}", headers=m.ui).json()
        planned = [(a["dst_rel"], a["conflict"]) for a in plan["actions"]]
        assert planned == [("精選/看海.mov", "none"), ("精選/爬山.mov", "none")], bad


@pytest.mark.tc("VID-COPY-019")
def test_a_stopped_copy_tells_where_the_rest_was_going(movie):
    m = movie
    body, proofs = pair(m)
    oid = start(m, body)
    finish(m, lease(m), {"status": "done", "items": proofs})
    pid = status(m, oid)["plan_id"]
    m.client.post(f"{PLAN}/{pid}/approve", headers=m.ui)
    task = lease(m, "apply")
    first = task["payload"]["actions"][0]
    done = {"action_id": first["action_id"], "status": "done", "dst_rel": first["dst_rel"]}
    finish(m, task, {"status": "partially_applied", "results": [done]})
    plan = m.client.get(f"{PLAN}/{pid}", headers=m.ui).json()
    assert plan["status"] == "partially_applied" and plan["outcome"]["failed"] == 0
    assert [a["status"] for a in plan["actions"]] == ["done", "planned"]
    assert plan["video_copy"] == {"target": body["target"], "layout": "flat"}  # enough to ask for the rest again


@pytest.mark.tc("VID-COPY-020")
def test_no_space_is_asked_for_what_is_there_already(movie):
    """回歸：沒有需要複製的影片，仍寫「估計需 17 KB」。"""
    m = movie
    for conflict, needed in (("exists_same", []), ("none", [8192])):
        oid = start(m)
        found = [{"dst_rel": "精選/2024/03/看海.mov", "conflict": conflict}]
        finish(m, lease(m), {"status": "done", "items": [proof(m)], "destinations": found})
        plan = m.client.get(f"{PLAN}/{status(m, oid)['plan_id']}", headers=m.ui).json()
        assert [row["required_bytes"] for row in plan["output_space"]] == needed


@pytest.mark.tc("VID-COPY-023")
def test_a_stopped_copy_leaves_no_work_queued_in_the_activity_list(movie):
    """回歸：取消影片複製後，活動一直列著一個「整理 · 排隊中」。"""
    m = movie
    body, proofs = pair(m)
    oid = start(m, body)
    finish(m, lease(m), {"status": "done", "items": proofs})
    pid = status(m, oid)["plan_id"]
    m.client.post(f"{PLAN}/{pid}/approve", headers=m.ui)
    task = lease(m, "apply")
    job_id = m.sql("select job_id from output_plan where id=:p", p=pid).scalar()
    assert m.client.post(f"/api/v1/jobs/{job_id}/cancel", headers=m.ui).status_code == 200
    first = task["payload"]["actions"][0]
    done = {"action_id": first["action_id"], "status": "done", "dst_rel": first["dst_rel"]}
    finish(m, task, {"status": "partially_applied", "results": [done]})
    live = "select type, status from operation where status in ('queued','running','waiting','cancelling')"
    assert m.sql(live).all() == []
    # one that an earlier version left behind goes when the worker starts
    m.sql("insert into operation(id,type,status,subject,seq) values (:i,'job.label','queued','{}',1)", i=job_id)
    register(m, boot="boot-2")
    assert m.sql(live).all() == []
