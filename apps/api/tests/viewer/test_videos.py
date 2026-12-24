"""Local video indexing and search, with a real PostgreSQL/pgvector and leased Worker messages (ADR-0059)."""

import io
from datetime import UTC, datetime

import pytest
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M
from PIL import Image

FP = "siglip2-so400m-384@fixture:1"
API = "/api/v1"
WORKER = "/worker-api/v1"


@pytest.fixture
def lib(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path, clock=FakeClock(datetime(2026, 1, 2, tzinfo=UTC)))
    yield m
    m.eng.dispose()
    m.client.app.state.opa.engine.dispose()


def _post(m, path, data=None, status=200):
    response = m.client.post(path, json=data, headers=m.ui)
    assert response.status_code == status, (path, response.text)
    return response.json() if status != 204 else None


def _get(m, path, **params):
    response = m.client.get(f"{API}{path}", params=params, headers=m.ui)
    assert response.status_code == 200, response.text
    return response.json()


def _start(m, source=None):
    result = _post(m, f"{API}/sources/{source or m.src}/videos/index", status=202)
    assert result["operation_id"] == result["task_id"]
    return result["operation_id"]


def _lease(m, oid, boot="one"):
    task = _post(m, f"{WORKER}/lease", {"worker_id": "w1", "boot_id": boot})
    assert task["id"] == oid and task["kind"] == "video_index"
    assert task["payload"]["root_alias"] in ("photos", "inbox")
    return task


def clip(rel, date="2026-06-12", vectors=(), fp=FP):
    return {
        "rel": rel,
        "size_bytes": 2048,
        "modified_at": date + "T00:05:00+08:00",
        "duration_ms": 3000 if vectors else None,
        "frames": [
            {"hash": str(i + 1) * 64, "at_ms": t, "vec": vec}
            for i, (vec, t) in enumerate(zip(vectors, (300, 1500, 2700), strict=False))
        ],
        "fingerprint": fp if vectors else None,
    }


def _page(m, task, entries):
    return _post(
        m,
        f"{WORKER}/tasks/{task['id']}/progress",
        {
            "cursor": task["payload"]["generation"],
            "entries": entries,
            "progress": {"done": len(entries), "total": len(entries), "unit": "files"},
        },
    )


def _finish(m, task, **outcome):
    return _post(
        m, f"{WORKER}/tasks/{task['id']}/complete", {"result": {"generation": task["payload"]["generation"], **outcome}}
    )


def _index(m, entries, source=None):
    task = _lease(m, _start(m, source))
    assert _page(m, task, entries)["status"] == "ok"
    _finish(m, task, indexed=len(entries))
    return task["id"]


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-PREP-002")
def test_index_rejects_invalid_identities_and_a_legacy_rescan_clears_the_old_one(lib):
    task = _lease(lib, _start(lib))
    path = f"{WORKER}/tasks/{task['id']}/progress"
    for bad in ("", "x" * 64, "F" * 64, "1" * 63, "1" * 65, ["0" * 64], True):
        entry = {**clip("broken.mp4"), "file_identity": bad}
        body = {"cursor": task["payload"]["generation"], "entries": [clip("legacy.mov"), entry]}
        response = lib.client.post(path, json=body, headers=lib.ui)
        assert response.status_code == 422, response.text
        assert lib.sql("select count(*) from video").scalar_one() == 0
    fresh = {**clip("fresh.mp4"), "file_identity": "af" * 32}
    _page(lib, task, [fresh])
    _finish(lib, task, indexed=1)
    assert lib.sql("select file_identity from video").scalar_one() == fresh["file_identity"]
    _index(lib, [clip("fresh.mp4")])
    assert lib.sql("select file_identity from video").scalar_one() is None


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-014")
def test_worker_dates_are_validated_and_legacy_messages_clear_stale_metadata(lib):
    m = lib
    task = _lease(m, _start(m))
    path = f"{WORKER}/tasks/{task['id']}/progress"
    for value, origin in (
        ("1904-01-01T00:00:00Z", "stream"),
        ("2030-01-01T00:00:00Z", "stream"),
        ("2025-04-01T13:45:00", "container"),
        ("2025-04-01T13:45:00+08:00", "arbitrary text"),
        ("2025-04-01T13:45:00+08:00", None),
        (None, "stream"),
        (["2025-04-01T13:45:00Z"], "stream"),
    ):
        entry = {**clip("broken.mp4"), "created_at": value, "created_source": origin}
        body = {"cursor": task["payload"]["generation"], "entries": [clip("legacy.mov"), entry]}
        response = m.client.post(path, json=body, headers=m.ui)
        assert response.status_code == 422, response.text
        assert _get(m, "/videos")["indexed"] == 0
    valid = {**clip("fresh.mp4"), "created_at": "2025-04-01T13:45:00+08:00", "created_source": "container"}
    _page(m, task, [valid, clip("legacy.mov")])
    _finish(m, task, indexed=2)
    rows = {v["name"]: v for v in _get(m, "/videos")["items"]}
    assert rows["fresh.mp4"]["created_at"] == valid["created_at"]
    assert rows["fresh.mp4"]["created_source"] == "container"
    assert rows["legacy.mov"]["created_at"] is None and rows["legacy.mov"]["created_source"] is None
    _index(m, [clip("fresh.mp4")])
    assert _get(m, "/videos", date_basis="created")["total"] == 0
    assert _get(m, "/videos")["items"][0]["created_at"] is None


@pytest.mark.integration
@pytest.mark.tc("VID-015")
def test_source_calendar_basis_inclusive_dates_real_time_order_and_pagination(lib):
    m = lib
    # Although east has the later local date, it is 90 minutes earlier on a shared timeline.
    east = {**clip("east.mp4", "2025-12-05"), "created_at": "2025-01-01T00:30:00+08:00", "created_source": "stream"}
    west = {**clip("west.mp4", "2025-12-04"), "created_at": "2024-12-31T18:00:00Z", "created_source": "container"}
    _index(m, [east, west, clip("unknown.mov", "2025-05-04")])
    assert m.client.get(f"{API}/videos", params={"date_basis": "any"}, headers=m.ui).status_code == 422
    default = _get(m, "/videos")
    assert _get(m, "/videos", date_basis="modified") == default
    assert [x["name"] for x in default["items"]] == ["east.mp4", "west.mp4", "unknown.mov"]
    assert all(x["date_source"] == "modified" for x in default["items"])
    created = _get(m, "/videos", date_basis="created")
    assert created["total"] == 2 and created["indexed"] == 3
    assert [x["name"] for x in created["items"]] == ["west.mp4", "east.mp4"]
    assert created["items"][1]["created_at"] == east["created_at"]
    assert _get(m, "/videos", q="2025-01-01")["total"] == 0
    date_match = _get(m, "/videos", q="2025-01-01", date_basis="created")["items"]
    assert [(x["name"], x["match"]) for x in date_match] == [("east.mp4", "date")]
    opts = {"date_basis": "best", "from": "2024-12-31", "to": "2025-01-01"}
    before = _get(m, "/videos", **opts)["items"]
    assert [x["name"] for x in before] == ["west.mp4"]
    opts.update({"from": "2025-01-01", "to": "2025-05-05"})
    page = _get(m, "/videos", **opts, limit=1)
    next_page = _get(m, "/videos", **opts, limit=1, offset=1)
    assert page["total"] == next_page["total"] == 2
    assert [(x["name"], x["date_source"]) for x in page["items"] + next_page["items"]] == [
        ("unknown.mov", "modified"),
        ("east.mp4", "created"),
    ]
    assert _get(m, "/videos", **opts, offset=2)["items"] == []


@pytest.mark.integration
@pytest.mark.tc("VID-016")
def test_date_basis_is_applied_to_visual_hits_and_opt_in_suggestions(lib, monkeypatch):
    from opagent_api import search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    q = "小貓窩在沙發上"

    def dated(name, day, vec):
        return {**clip(name, vectors=(vec,)), "created_at": day + "T00:30:00+08:00", "created_source": "container"}

    _index(
        m,
        [
            dated("direct.mp4", "2025-02-01", [1, 0]),
            dated("similar.mp4", "2025-02-01", [0, 1]),
            dated("outside.mp4", "2025-02-02", [1, 0]),
            dated("other.mp4", "2025-01-31", [0, 1]),
            clip("no-date.mp4", "2025-02-01", vectors=([0, 1],)),
        ],
    )
    monkeypatch.setattr(search, "query_vector", lambda st, text, space, **kw: [0, 1] if text == q else [1, 0])
    opts = {"q": q, "from": "2025-02-01", "to": "2025-02-02", "suggest": True}
    page = _get(m, "/videos", **opts, date_basis="created")
    assert page["total"] == 1 and [row["name"] for row in page["items"]] == ["direct.mp4"]
    assert [(row["name"], row["matched_at_ms"]) for row in page["suggested"]] == [("similar.mp4", 300)]
    assert {x["name"] for x in _get(m, "/videos", **opts, date_basis="best")["suggested"]} == {
        "similar.mp4",
        "no-date.mp4",
    }
    assert _get(m, "/videos", **opts)["total"] == 0


@pytest.mark.integration
@pytest.mark.tc("VID-004")
def test_video_operation_and_independent_inventory(lib, monkeypatch):
    m = lib
    oid = _start(m)
    assert _start(m) == oid
    assert _get(m, f"/operations/{oid}")["status"] == "queued"
    task = _lease(m, oid)
    assert _start(m) == oid
    assert _page(m, task, [clip("a.mp4"), clip("b.mov")])["status"] == "ok"
    op = _get(m, f"/operations/{oid}")
    assert op["type"] == "video.index" and op["subject"]["source_id"] == m.src
    assert op["status"] == "running" and op["progress"]["done"] == 2 and op["eta"]
    assert _get(m, "/videos")["indexed"] == 2
    _finish(m, task, indexed=2)
    assert _get(m, f"/operations/{oid}")["status"] == "succeeded"
    assert _index(m, [clip("c.avi")]) != oid
    assert [v["name"] for v in _get(m, "/videos")["items"]] == ["c.avi"]
    for table in ("asset", "asset_location", "search_doc", "output_plan", "job"):
        assert m.sql(f"select count(*) from {table}").scalar() == 0
    from opagent_api import routes_public

    def estimate(st, worker, kind, payload, **kw):
        assert worker == "w1" and kind == "video_estimate" and payload["source_id"] == m.src
        return {"expected_files": 1, "estimated_seconds": 2, "ffmpeg": True, "embedding": False}

    monkeypatch.setattr(routes_public, "worker_rpc", estimate)
    result = _get(m, f"/sources/{m.src}/videos/estimate")
    assert result["expected_files"] == 1 and result["ffmpeg"] is True


@pytest.mark.integration
@pytest.mark.tc("VID-005")
def test_video_metadata_dates_count_and_pagination(lib):
    m = lib
    _index(m, [clip("海邊/Surf.MOV"), clip("海邊/Beach.mp4", "2026-06-11"), clip("park/surf.WEBM")])
    _index(m, [clip("Other.avi")], m.inbox)
    all_items = _get(m, "/videos")
    assert (all_items["indexed"], all_items["previewed"], all_items["embedded"]) == (4, 0, 0)
    assert all(i["match"] == "all" and i["at_ms"] is None for i in all_items["items"])
    res = _get(m, "/videos", q="海邊 Surf", source_id=m.src, visual=False)
    item = res["items"][0]
    assert res["total"] == 1 and res["indexed"] == 3
    assert (item["root_alias"], item["rel_path"], item["name"], item["size_bytes"]) == (
        "photos",
        "海邊/Surf.MOV",
        "Surf.MOV",
        2048,
    )
    assert item["duration_ms"] is None and item["frames_ms"] == [] and item["match"] == "folder"
    assert _get(m, "/videos", q="SuRF")["total"] == 2
    date = _get(m, "/videos", **{"from": "2026-06-11", "to": "2026-06-12"})
    assert date["total"] == 1 and date["items"][0]["name"] == "Beach.mp4"
    assert _get(m, "/videos", q="2026-06-12")["total"] == 3
    first = _get(m, "/videos", limit=2)["items"]
    last = _get(m, "/videos", limit=2, offset=2)["items"]
    assert first + last == all_items["items"]
    beyond = _get(m, "/videos", limit=2, offset=4)
    assert beyond["total"] == 4 and not beyond["items"]
    assert _get(m, "/videos", q="%")["total"] == 0
    for params in (
        {"from": "2026-02-30"},
        {"from": "20260101"},
        {"from": "2026-01-02", "to": "2026-01-01"},
        {"q": "x" * 201},
        {"offset": -1},
        {"limit": 0},
        {"limit": 101},
    ):
        assert m.client.get(f"{API}/videos", params=params, headers=m.ui).status_code == 422


@pytest.mark.integration
@pytest.mark.tc("VID-006")
def test_video_visual_hits_select_the_best_time_once(lib, monkeypatch):
    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    _index(
        m,
        [
            clip("1.mov", vectors=([0.3, 0.8], [1.0, 0.0], [0.2, 0.7])),
            clip("2.mov", vectors=([0.01, 0.99],)),
            clip("3.mp4", vectors=([1.0, 0.0],), fp="other@1"),
            clip("4.mov", vectors=([1.0, 0.0, 0.1],)),
            clip("海邊.MOV"),
        ],
    )
    from opagent_api import search

    vectors = []
    monkeypatch.setattr(
        search, "query_vector", lambda st, q, space, **kw: vectors.append(space.fingerprint) or [1.0, 0.0]
    )
    res = _get(m, "/videos", q="海邊")
    assert vectors == [FP]
    assert (res["total"], res["previewed"], res["embedded"], res["visual_status"]) == (2, 4, 4, "available")
    assert [(v["name"], v["match"], v["at_ms"]) for v in res["items"]] == [
        ("海邊.MOV", "name", None),
        ("1.mov", "visual", 1500),
    ]
    assert res["items"][1]["frames_ms"] == [300, 1500, 2700]
    assert _get(m, "/videos", q="海邊", visual=False)["total"] == 1
    assert vectors == [FP]
    monkeypatch.setattr(search, "query_vector", lambda *a, **kw: None)
    res = _get(m, "/videos", q="海邊")
    assert (res["total"], res["visual_status"]) == (1, "unavailable")
    assert all(k not in str(res) for k in ("fingerprint", "content_hash", "vec"))


@pytest.mark.integration
@pytest.mark.tc("VID-HIT-001")
def test_video_visual_timestamp_survives_a_filename_hit_but_never_uses_the_cover(lib, monkeypatch):
    from opagent_api import search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    both = clip("beach-1.mp4", vectors=([1, 0], [0, 1], [0, 1]))
    both["frames"][0]["at_ms"] = 0  # A genuine match can be at the beginning.
    _index(m, [both, clip("beach-2.mp4", vectors=([0, 1], [0, 1], [0, 1])), clip("3.mov", vectors=([1, 0],))])
    monkeypatch.setattr(search, "query_vector", lambda *_a, **_kw: [1.0, 0.0])
    rows = {row["name"]: row for row in _get(m, "/videos", q="beach")["items"]}
    assert rows["beach-1.mp4"]["match"] == "name"
    assert rows["beach-1.mp4"].get("matched_at_ms") == rows["beach-1.mp4"]["at_ms"] == 0
    assert rows["beach-2.mp4"]["matched_at_ms"] is None and rows["beach-2.mp4"]["at_ms"] == 1500
    assert rows["3.mov"]["match"] == "visual" and rows["3.mov"]["matched_at_ms"] == 300
    for opts in ({"q": "beach", "visual": False}, {}):
        assert all(row["matched_at_ms"] is None for row in _get(m, "/videos", **opts)["items"])


@pytest.mark.security
@pytest.mark.integration
@pytest.mark.tc("VID-HIT-002")
def test_video_coverage_tracks_scoped_current_fingerprints_and_selected_worker(lib, monkeypatch):
    from opagent_api import search
    from opagent_api.routes_videos import search_videos

    m = lib
    st = m.client.app.state.opa
    _index(
        m,
        [
            clip("Album/one.mp4", vectors=([1, 0],)),
            clip("Album/old.mp4", vectors=([1, 0],), fp="old@v1"),
            clip("Album-extra/two.mp4", vectors=([1, 0],)),
        ],
    )
    _index(m, [clip("Inbox.mp4", vectors=([1, 0],))], m.inbox)
    _post(m, f"{WORKER}/register", {"worker_id": "w2", "roots": [{"alias": "inbox", "mode": "ro"}]})
    m.sql("update source set worker_id = 'w2' where id = :id", id=m.inbox)
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    scope = [{"source_id": m.src, "path": "Album"}]
    result = search_videos(st, folders=scope)
    assert result["embedded"] == 2 and result.get("current_embedded") == 1
    assert search_videos(st, folders=[])["current_embedded"] == 0
    assert search_videos(st, source_id=m.src)["current_embedded"] == 2
    asked = []
    monkeypatch.setattr(search, "query_vector", lambda *_a, **kw: asked.append(kw["local_worker_id"]) or [1.0, 0.0])
    combined = search_videos(st, q="beach")
    assert len(asked) == 1 and combined["embedded"] == 4
    assert combined["current_embedded"] == combined["total"] == {"w1": 2, "w2": 1}[asked[0]]
    m.sql("update worker set capabilities = capabilities - 'models'")
    stale = search_videos(st, q="beach", folders=scope)
    assert stale["embedded"] == 2 and stale["current_embedded"] == 0 and stale["visual_status"] == "unavailable"
    assert len(asked) == 1


@pytest.mark.integration
@pytest.mark.tc("VID-HIT-003")
def test_video_opt_in_suggestions_are_separate_from_all_hits_and_keep_dates_and_source(lib, monkeypatch):
    from opagent_api import search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    q = "小貓窩在沙發上"
    _index(
        m,
        [
            clip(f"{q}.mov", vectors=([0, 1],)),
            clip("visible-on-next-page.mp4", vectors=([1, 1],)),
            clip("similar.mov", vectors=([0, -1], [0, 1], [0, 1])),
            clip("yesterday.mov", date="2026-06-11", vectors=([0, 1],)),
            clip("tomorrow.mov", date="2026-06-13", vectors=([0, 1],)),
            clip("below-bar.mov", vectors=([-1, 0.08],)),
            clip("stale.mov", vectors=([0, 1],), fp="other@v1"),
            clip("wrong-dim.mov", vectors=([0, 1, 0],)),
        ],
    )
    _index(m, [clip("other-source.mov", vectors=([0, 1],))], m.inbox)
    requested = []

    def vec(st, text, space, *, local_worker_id):
        assert space.fingerprint == FP and local_worker_id == "w1"
        requested.append(text)
        return [0, 1] if text == q else [1, 0]

    monkeypatch.setattr(search, "query_vector", vec)
    params = {"q": q, "source_id": m.src, "from": "2026-06-12", "to": "2026-06-13", "limit": 1}
    ordinary = _get(m, "/videos", **params)
    assert "suggested" not in ordinary and q not in requested
    result = _get(m, "/videos", **params, suggest=True)
    assert result.get("suggestion_status") == "available"
    assert result["items"] == ordinary["items"] and result["total"] == ordinary["total"] == 2
    assert [item["name"] for item in result["suggested"]] == ["similar.mov"]
    similar = result["suggested"][0]
    assert similar["match"] == "suggested" and similar["matched_at_ms"] == similar["at_ms"] == 1500
    assert not {"vec", "fingerprint", "score", "content_hash"} & similar.keys()
    for opts in ({"offset": 1}, {"visual": False}):
        page = _get(m, "/videos", **params, suggest=True, **opts)
        assert page["suggested"] == [] and page["suggestion_status"] == "unused"
    assert requested.count(q) == 1


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-HIT-004")
def test_video_similarity_scoped_and_bounded_even_with_no_direct_hit(lib, monkeypatch):
    from opagent_api import search
    from opagent_api.routes_videos import search_videos

    m = lib
    st = m.client.app.state.opa
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    _index(
        m,
        [clip(f"Album/{n:02d}.mov", vectors=([0, 1],)) for n in range(10)]
        + [clip("Album-other/secret.mov", vectors=([0, 1],))],
    )
    raw = "雨後有彩虹的湖畔"
    requested = []
    monkeypatch.setattr(search, "query_vector", lambda st, q, space, **kw: requested.append(q) or [0, 1])
    direct = _get(m, "/videos", q=raw, suggest=True)
    assert direct.get("suggestion_status") == "available" and len(direct["suggested"]) == 8
    assert direct["total"] == 0 and not direct["items"] and direct["visual_status"] == "unavailable"
    scope = [{"source_id": m.src, "path": "Album"}]
    scoped = search_videos(st, raw, folders=scope, limit=3, suggest=True)
    assert len(scoped["suggested"]) == 3 and all(i["rel_path"].startswith("Album/") for i in scoped["suggested"])
    assert search_videos(st, raw, folders=[], suggest=True)["suggested"] == []
    assert requested == [raw, raw]
    m.sql("update worker set capabilities = jsonb_set(capabilities,'{models,embed}','\"unverified@v1\"')")
    m.sql("update video set fingerprint = 'unverified@v1'")
    unknown = _get(m, "/videos", q=raw, suggest=True)
    assert unknown["suggested"] == [] and unknown["suggestion_status"] == "unavailable"
    assert requested == [raw, raw]


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-HIT-004")
def test_video_similarity_never_sends_persons_dates_or_negation_and_requires_local_ui(lib, monkeypatch):
    from opagent_api import faces, search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    _index(m, [clip("sample.mov", vectors=([0, 1],))])
    requested = []
    monkeypatch.setattr(search, "query_vector", lambda st, q, space, **kw: requested.append(q) or [0, 1])
    monkeypatch.setattr(faces, "person_aliases", lambda c: {"蜜糖": "person-test"})
    for q in ("王小明在海邊", "蜜糖在森林裡", "去年六月在沙灘上", "找出沒有小孩的海邊", "分類海邊的照片"):
        blocked = _get(m, "/videos", q=q, suggest=True)
        assert blocked.get("suggestion_status") == "unused" and blocked["suggested"] == []
        assert q not in requested
    for headers in ({}, {**m.ui, "Authorization": "Bearer opagent_pat_fake"}):
        res = m.client.get(f"{API}/videos", headers=headers, params={"q": "雨後有彩虹的湖畔", "suggest": True})
        assert res.status_code == 403
    assert "雨後有彩虹的湖畔" not in requested


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-HIT-005")
def test_video_negative_terms_and_names_do_not_turn_into_positive_scene_matches(lib, monkeypatch):
    from opagent_api import faces, search
    from opagent_api.routes_videos import search_videos

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    _index(m, [clip("不含貓的窗邊.mov", vectors=([0, 1],)), clip("sample.mov", vectors=([0, 1],))])
    requested = []
    monkeypatch.setattr(search, "query_vector", lambda st, q, space, **kw: requested.append(q) or [0, 1])
    monkeypatch.setattr(faces, "person_aliases", lambda c: {"蜜糖": "pretend-id"})
    for q in ("不含貓的窗邊", "蜜糖在森林裡", "王小明在海邊", "找出沒有小孩的海邊", "幫我整理貓咪的照片"):
        for suggest in ("false", "true"):
            result = _get(m, "/videos", q=q, suggest=suggest)
            assert not requested, (q, requested)
            assert result["visual_status"] == "unavailable" and not result.get("suggested")
            assert result["total"] == int(q == "不含貓的窗邊")
            for row in result["items"]:
                assert row["match"] == "name" and row["matched_at_ms"] is None
    # The internal scoped reader used by MCP has no permission to consult face aliases.
    monkeypatch.setattr(faces, "person_aliases", lambda c: pytest.fail("profile names requested without a UI"))
    assert search_videos(m.client.app.state.opa, "不含貓的窗邊")["total"] == 1
    assert search_videos(m.client.app.state.opa, "beach")["total"] == 2
    assert requested == ["beach"]


@pytest.mark.integration
@pytest.mark.tc("VID-HIT-005")
def test_video_similarity_explicit_boolean_does_not_change_direct_search(lib, monkeypatch):
    from opagent_api import search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    _index(m, [clip("sample.mov", vectors=([1, 0],))])
    requested = []
    monkeypatch.setattr(search, "query_vector", lambda st, q, space, **kw: requested.append(q) or [1, 0])
    raw = "小貓窩在沙發上"
    for value in ("false", "0", "off"):
        result = _get(m, "/videos", q=raw, suggest=value)
        assert "suggested" not in result and result["total"] == 1
    bad = m.client.get(f"{API}/videos", headers=m.ui, params={"q": raw, "suggest": "unexpected"})
    assert bad.status_code == 422 and len(requested) == 3 and raw not in requested
    disabled = _get(m, "/videos", q=raw, suggest="true", visual="false")
    assert disabled["total"] == 0 and disabled["suggestion_status"] == "unused" and len(requested) == 3
    assert _get(m, "/videos", q="貓")["total"] == 1
    assert _get(m, "/videos", q="beach")["total"] == 1
    for place in ("海浪與沙灘", "富士山下的紅色汽車"):
        assert _get(m, "/videos", q=place)["total"] == 1


@pytest.mark.integration
@pytest.mark.tc("VID-HIT-006")
def test_video_untranslated_subject_must_not_collapse_into_only_its_setting(lib, monkeypatch):
    from opagent_api import search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    _index(m, [clip("shore.mov", vectors=([1, 0],))])
    asked = []

    def vector(st, text, space, **kwargs):
        asked.append(text)
        # The clip contains a beach. Nothing in this fixture supports a more specific subject.
        return [1, 0] if text == "beach" else [0, 1]

    monkeypatch.setattr(search, "query_vector", vector)
    for q in ("海邊施工的起重機", "在海邊的北極熊"):
        direct = _get(m, "/videos", q=q)
        assert direct["total"] == 0 and "beach" not in asked and q not in asked
        manual = _get(m, "/videos", q=q, suggest=True)
        assert manual["total"] == 0 and manual["suggested"] == []
        assert manual["suggestion_status"] == "available" and q in asked and "beach" not in asked
    assert _get(m, "/videos", q="海邊")["total"] == 1 and asked[-1] == "beach"


@pytest.mark.security
@pytest.mark.integration
@pytest.mark.tc("VID-007")
def test_video_scope_covers_counts_and_frames_are_ui_only(lib):
    m = lib
    _index(m, [clip("day%_1/a.mp4", vectors=([1, 0],)), clip("day%_12/b.mp4"), clip("dayXX1/c.mp4")])
    _index(m, [clip("day%_1/other.mp4")], m.inbox)
    from opagent_api.routes_videos import search_videos

    st = m.client.app.state.opa
    assert search_videos(st, folders=[])["indexed"] == 0
    data = search_videos(st, folders=[{"source_id": m.src, "path": "day%_1"}])
    assert [data[k] for k in ("total", "indexed", "previewed", "embedded")] == [1, 1, 1, 1]
    item = data["items"][0]
    assert item["name"] == "a.mp4"
    frames = f"{API}/videos/{item['id']}/frames"
    h = "1" * 64
    f = m.thumbs / h[:2] / f"{h}.video.webp"
    f.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (42, 32), "navy").save(f)
    r = m.client.get(f"{frames}/300", headers=m.ui)
    assert r.status_code == 200 and r.headers["content-type"] == "image/webp"
    assert Image.open(io.BytesIO(r.content)).size == (42, 32)
    assert m.client.get(f"{frames}/299", headers=m.ui).status_code == 404
    for path in (f"{API}/videos", f"{frames}/300"):
        assert m.client.get(path).status_code == 403
        assert m.client.get(path, headers={**m.ui, "Authorization": "Bearer opagent_pat_fake"}).status_code == 403
    m.sql("update worker set capabilities = jsonb_set(capabilities,'{deployment}','\"remote\"')")
    assert _get(m, "/videos")["indexed"] == 0
    assert m.client.get(f"{frames}/300", headers=m.ui).status_code == 404
    assert m.client.post(f"{API}/sources/{m.src}/videos/index", headers=m.ui).status_code == 403


@pytest.mark.integration
@pytest.mark.tc("VID-007")
def test_video_preflight(lib):
    m = lib
    path = f"{API}/sources/{m.src}/videos/index"
    assert m.client.post(path).status_code == 403
    assert m.client.post(f"{API}/sources/unknown/videos/index", headers=m.ui).status_code == 404
    m.sql("update worker set last_heartbeat_at = NULL")
    r = m.client.post(path, headers=m.ui)
    assert r.status_code == 409 and r.json()["blockers"][0]["code"] == "WORKER_OFFLINE"
    assert r.json()["blockers"][0]["fixes"]


@pytest.mark.integration
@pytest.mark.tc("VID-008")
def test_video_pause_resume_cancel_and_recovery(lib):
    m = lib
    _index(m, [clip("stay.mp4")])
    oid = _start(m)
    op = f"{API}/operations/{oid}"
    assert _post(m, f"{op}/cancel")["status"] == "cancelled"
    _post(m, f"{WORKER}/lease", {"worker_id": "w1"}, status=204)
    oid = _start(m)
    op = f"{API}/operations/{oid}"
    task = _lease(m, oid)
    _post(m, f"{op}/pause")
    assert _page(m, task, [clip("more.mp4")])["control"] == "pause"
    _finish(m, task, status="paused")
    assert _get(m, f"/operations/{oid}")["status"] == "paused"
    assert _start(m) == oid
    _post(m, f"{op}/resume")
    task = _lease(m, oid)
    _post(m, f"{op}/cancel")
    assert _page(m, task, [])["control"] == "cancel"
    _finish(m, task, status="cancelled")
    assert _get(m, f"/operations/{oid}")["status"] == "cancelled"
    assert _get(m, "/videos", q="stay")["total"] == 1
    oid = _start(m)
    previous = _lease(m, oid)
    _post(m, f"{WORKER}/register", {"worker_id": "w1", "boot_id": "two", "roots": [{"alias": "photos", "mode": "ro"}]})
    task = _lease(m, oid, boot="two")
    assert _page(m, previous, [clip("stale.mp4")])["status"] == "ignored"
    assert _finish(m, previous, indexed=0)["status"] == "ignored"
    assert _get(m, "/videos", q="stale")["total"] == 0
    _page(m, task, [clip("after.mp4")])
    _finish(m, task, indexed=1)
    assert _get(m, f"/operations/{oid}")["status"] == "succeeded"
    assert [v["name"] for v in _get(m, "/videos")["items"]] == ["after.mp4"]


@pytest.mark.integration
@pytest.mark.tc("VID-010")
def test_video_observable_partial_results_and_incomplete_inventory(lib):
    m = lib
    long = clip("long.mov", vectors=([1, 0], [0, 1], [1, 0]))
    long.update(duration_ms=2_000_000, sample_target=9, preview_issue="partial", visual_issue=None)
    bad = clip("bad.mov")
    bad.update(sample_target=0, preview_issue="decode_failed", visual_issue=None)
    oid = _index(m, [bad, long])
    data = _get(m, "/videos")
    actual = {i["name"]: i for i in data["items"]}
    assert actual["long.mov"].get("sample_target") == 9 and actual["long.mov"]["preview_issue"] == "partial"
    assert actual["bad.mov"]["preview_issue"] == "decode_failed"
    report = _get(m, f"/operations/{oid}")["result"]
    assert report["indexed"] == 2 and report["previewed"] == report["embedded"] == report["partial"] == 1
    assert report["issues"] == {"decode_failed": 1, "partial": 1}
    task = _lease(m, _start(m))
    _page(m, task, [clip("fresh.mp4")])
    _finish(m, task, indexed=2)
    state = _get(m, f"/operations/{task['id']}")
    assert state["status"] == "failed" and state["error"]["code"] == "VIDEO_INDEX_INCOMPLETE"
    assert _get(m, "/videos")["total"] == 3


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-010")
def test_video_overlap_and_report_boundaries(lib):
    m = lib
    sub = _post(m, f"{API}/sources", {"root_alias": "photos", "sub_path": "A"}, status=201)["id"]
    _index(m, [clip("A/x.mp4"), clip("AB/y.mp4")])
    task = _lease(m, _start(m, sub))
    for rel in ("AB/other.mp4", "A/../escape.mp4", "A/x.png", "A/http:bad.mp4"):
        _post(
            m,
            f"{WORKER}/tasks/{task['id']}/progress",
            {"cursor": task["payload"]["generation"], "entries": [clip(rel)]},
            status=422,
        )
    _post(
        m,
        f"{WORKER}/tasks/{task['id']}/progress",
        {
            "cursor": task["payload"]["generation"],
            "entries": [{**clip("A/file.mp4"), "preview_issue": "C:/private/location.mp4"}],
        },
        status=422,
    )
    long = clip("A/x.mp4")
    long.update(
        duration_ms=2_000_000,
        sample_target=9,
        frames=[{"at_ms": i * 200_000, "hash": "f" * 64} for i in range(9)],
        visual_issue="model_unavailable",
    )
    _page(m, task, [long])
    _finish(m, task, indexed=1)
    assert _get(m, "/videos")["total"] == 2
    from opagent_api.routes_videos import search_videos

    st = m.client.app.state.opa
    assert search_videos(st, folders=[{"source_id": "-", "path": ""}])["indexed"] == 0
    data = search_videos(st, folders=[{"source_id": sub, "path": "A"}])
    assert data["total"] == data["indexed"] == data["previewed"] == 1
    assert data["items"][0]["visual_issue"] == "model_unavailable"
    assert data["items"][0]["rel_path"] == "A/x.mp4"


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-008")
def test_video_tray_pause_all_and_resume_all_needs_local_launch_authority(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path, clock=FakeClock(), launch_token="synthetic-test-session")
    try:
        oid = _start(m)
        tray = {"Authorization": m.ui["Authorization"]}
        assert m.client.post(f"{API}/operations/pause-all", headers=tray).json()["paused"] == [oid]
        assert _get(m, f"/operations/{oid}")["status"] == "paused"
        assert m.client.post(f"{API}/operations/resume-all", headers=tray).json()["resumed"] == [oid]
        assert _get(m, f"/operations/{oid}")["status"] == "queued"
        assert m.client.get(f"{API}/videos", headers=tray).status_code == 403
    finally:
        m.eng.dispose()
        m.client.app.state.opa.engine.dispose()


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("VID-007")
def test_video_toolbar_bulk_pause_needs_authority(lib):
    m = lib
    oid = _start(m)
    assert m.client.post(f"{API}/operations/pause-all").status_code == 403
    assert _get(m, f"/operations/{oid}")["status"] == "queued"
    assert (
        m.client.get(f"{API}/videos", headers={**m.ui, "Authorization": "bearer opagent_pat_fake"}).status_code == 403
    )


@pytest.mark.integration
@pytest.mark.tc("VID-IDX-001")
def test_the_index_keeps_its_elapsed_and_paused_time_across_reloads(lib):
    """回歸（影片對抗審查）：active_ms 與 paused_ms 永遠是 0，重新整理後經過時間從頭算（不變量 9）。"""
    m = lib
    clock = m.client.app.state.opa.clock
    oid = _start(m)
    clock.advance(30)  # waiting in the queue is not working
    assert _get(m, f"/operations/{oid}")["active_ms"] == 0
    task = _lease(m, oid)
    clock.advance(12)
    _page(m, task, [clip("a.mp4")])
    clock.advance(3)
    row = _get(m, f"/operations/{oid}")
    assert (row["active_ms"], row["paused_ms"]) == (15_000, 0)
    # the browser adds what passes after this answer, against the server's clock
    assert row["server_now_ms"] == row["updated_at_ms"] == round(clock.now().timestamp() * 1000)
    assert next(o for o in _get(m, "/operations") if o["id"] == oid)["active_ms"] == 15_000
    _post(m, f"{API}/operations/{oid}/pause")
    _page(m, task, [])
    _finish(m, task, status="paused")
    clock.advance(60)
    row = _get(m, f"/operations/{oid}")
    assert (row["status"], row["active_ms"], row["paused_ms"]) == ("paused", 15_000, 60_000)
    _post(m, f"{API}/operations/{oid}/resume")
    task = _lease(m, oid)
    clock.advance(5)
    _page(m, task, [clip("a.mp4")])
    _finish(m, task, indexed=1)
    clock.advance(100)
    row = _get(m, f"/operations/{oid}")
    assert (row["status"], row["active_ms"], row["paused_ms"]) == ("succeeded", 20_000, 60_000)


@pytest.mark.integration
@pytest.mark.tc("VID-IDX-004")
def test_progress_never_goes_back_after_a_pause_or_a_restart_and_the_known_ones_are_not_the_rate(lib):
    m = lib
    clock = m.client.app.state.opa.clock
    oid = _start(m)
    task = _lease(m, oid)

    def report(task, done, fraction, took=10):
        clock.advance(took)
        body = {"done": done, "total": 10, "unit": "files", "known": 4, "fraction": fraction}
        path = f"{WORKER}/tasks/{task['id']}/progress"
        _post(m, path, {"cursor": task["payload"]["generation"], "progress": body})
        return _get(m, f"/operations/{oid}")

    seen = [report(task, 0, 0.0), report(task, 4, 0.0, took=0.1), report(task, 5, 0.17), report(task, 6, 0.33)]
    # four of ten passed at once; each of the six that take time takes ten seconds: forty more, not fourteen
    assert seen[-1]["eta"]["p50_s"] == pytest.approx(40, abs=3)
    _post(m, f"{API}/operations/{oid}/pause")
    _finish(m, task, status="paused")
    _post(m, f"{API}/operations/{oid}/resume")
    task = _lease(m, oid)
    seen += [report(task, 0, 0.0), report(task, 6, 0.01)]  # it walks through the folder again
    _post(m, f"{WORKER}/register", {"worker_id": "w1", "boot_id": "two", "roots": [{"alias": "photos", "mode": "ro"}]})
    task = _lease(m, oid, boot="two")
    seen += [report(task, 0, 0.0), report(task, 7, 0.5), report(task, 10, 1.0)]
    progress = [(s["progress"]["done"], s["progress"]["fraction"]) for s in seen]
    assert progress == sorted(progress), progress
    assert progress[4] == (6, 0.33) and progress[-1] == (10, 1.0) and 0.33 < progress[-2][1] < 1
    assert all(s["progress"]["total"] == 10 and s["progress"]["known"] == 4 for s in seen)


@pytest.mark.integration
@pytest.mark.tc("VID-IDX-005")
def test_a_cancelled_index_says_how_many_are_missing(lib):
    """回歸（影片對抗審查）：取消後沒有任何地方說被取消了，也不知道還有幾部沒有索引。"""
    m = lib
    oid = _start(m)
    task = _lease(m, oid)
    path = f"{WORKER}/tasks/{task['id']}/progress"
    body = {"cursor": task["payload"]["generation"], "entries": [clip("a.mp4"), clip("b.mp4")]}
    _post(m, path, {**body, "progress": {"done": 2, "total": 7, "unit": "files"}})
    _post(m, f"{API}/operations/{oid}/cancel")
    _post(m, path, {"cursor": task["payload"]["generation"], "progress": {"done": 2, "total": 7, "unit": "files"}})
    _finish(m, task, status="cancelled")
    op = _get(m, f"/operations/{oid}")
    assert op["status"] == "cancelled" and op["result"] == {"indexed": 2, "total": 7, "missing": 5}
    assert _get(m, "/videos")["indexed"] == 2  # what was done is kept
    # cancelled before anything was counted: it does not make up a number
    oid = _start(m)
    _post(m, f"{API}/operations/{oid}/cancel")
    assert _get(m, f"/operations/{oid}")["result"] is None


@pytest.mark.integration
@pytest.mark.tc("VID-IDX-006")
def test_files_that_were_left_out_are_counted_and_named_for_the_local_ui_only(lib):
    m = lib
    url = f"{API}/sources/{m.src}/videos/skipped"
    assert m.client.get(url, headers=m.ui).json() == {"total": 0, "items": []}
    task = _lease(m, _start(m))
    _page(m, task, [clip("a.mp4")])
    left = [{"rel": "旅行/old.rmvb", "reason": "format"}, {"rel": "cloud.mp4", "reason": "cloud"}]
    junk = [{"rel": 5, "reason": "format"}, {"rel": "x.dv", "reason": "C:/private"}, "text"]
    _finish(m, task, indexed=1, skipped={"total": 9, "items": left + junk})
    assert m.client.get(url, headers=m.ui).json() == {"total": 9, "items": left}
    assert m.client.get(url).status_code == 403
    assert "rmvb" not in str(_get(m, f"/operations/{task['id']}"))
    task = _lease(m, _start(m))
    _page(m, task, [clip("a.mp4")])
    _finish(m, task, indexed=1)
    assert m.client.get(url, headers=m.ui).json() == {"total": 0, "items": []}


@pytest.mark.integration
@pytest.mark.tc("VID-017")
def test_dates_as_people_write_them(lib):
    """回歸（影片對抗審查）：2021年2月、2021/02、七月 都找不到。"""
    m = lib
    days = {"feb.mp4": "2021-02-03", "feb-later.mp4": "2021-02-20", "july.mp4": "2022-07-01", "nov.mp4": "2021-11-02"}
    _index(m, [clip(f"x/{name}", day) for name, day in days.items()] + [clip("七月/plain.mp4", "2020-01-01")])
    for q, names in {
        "2021年2月": {"feb.mp4", "feb-later.mp4"},
        "2021 年 2 月": {"feb.mp4", "feb-later.mp4"},
        "2021/02": {"feb.mp4", "feb-later.mp4"},
        "2021/2/3": {"feb.mp4"},
        "2021.02.20": {"feb-later.mp4"},
        "2021-2": {"feb.mp4", "feb-later.mp4"},
        "2021年": {"feb.mp4", "feb-later.mp4", "nov.mp4"},
        "2021年2月3日": {"feb.mp4"},
        "七月": {"july.mp4", "plain.mp4"},  # the month, and a folder of that name
        "十一月": {"nov.mp4"},
        "7月1日": {"july.mp4"},
        "2月 later": {"feb-later.mp4"},
        "2021年2月later": {"feb-later.mp4"},
        "2021-02-03": {"feb.mp4"},
        "2021年13月": set(),
        "2021/02/31": set(),
    }.items():
        found = _get(m, "/videos", q=q, visual=False)
        assert {v["name"] for v in found["items"]} == names, q


@pytest.mark.integration
@pytest.mark.tc("VID-018")
def test_a_date_beside_a_scene_limits_the_scene(lib, monkeypatch):
    from opagent_api import search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    _index(m, [clip("a.mp4", "2021-02-03", ([1, 0],)), clip("b.mp4", "2022-02-03", ([1, 0],))])
    asked = []
    monkeypatch.setattr(search, "query_vector", lambda st, q, space, **kw: asked.append(q) or [1, 0])
    page = _get(m, "/videos", q="2021年2月 海邊")
    assert [(v["name"], v["match"]) for v in page["items"]] == [("a.mp4", "visual")] and asked == ["beach"]


@pytest.mark.integration
@pytest.mark.tc("VID-019")
def test_short_words_match_words_or_their_beginning(lib):
    """回歸（影片對抗審查）：cat 找到 vacation，sea 找到 chelsea。"""
    m = lib
    names = ["vacation.mp4", "my cat.mp4", "MyCat2.mp4", "cats_2021.mp4", "chelsea.mp4", "seaside.mp4", "IMG_0123.mp4"]
    _index(m, [clip(n) for n in names] + [clip("education/x.mp4"), clip("看海/貓.mp4")])
    for q, found in {
        "cat": {"my cat.mp4", "MyCat2.mp4", "cats_2021.mp4"},
        "SEA": {"seaside.mp4"},
        "012": {"IMG_0123.mp4"},
        "123": set(),
        "IMG": {"IMG_0123.mp4"},
        "海": {"貓.mp4"},
        "mp4": {*names, "x.mp4", "貓.mp4"},
        "cati": {"vacation.mp4", "x.mp4"},  # four letters: anywhere, as before
        ".*": set(),
    }.items():
        assert {v["name"] for v in _get(m, "/videos", q=q, visual=False)["items"]} == found, q


@pytest.mark.integration
@pytest.mark.tc("VID-020")
def test_files_nobody_can_watch_do_not_come_first(lib):
    m = lib
    broken = {**clip("newest broken.mp4", "2026-06-20"), "preview_issue": "decode_failed"}
    _index(m, [broken, clip("old.mp4", "2020-01-01", ([1, 0],)), clip("older.mp4", "2019-01-01", ([1, 0],))])
    assert [v["name"] for v in _get(m, "/videos")["items"]] == ["old.mp4", "older.mp4", "newest broken.mp4"]
    pages = [_get(m, "/videos", limit=1, offset=n)["items"][0]["name"] for n in range(3)]
    assert pages == ["old.mp4", "older.mp4", "newest broken.mp4"]
    assert _get(m, "/videos", q="broken")["items"][0]["name"] == "newest broken.mp4"


@pytest.mark.integration
@pytest.mark.tc("VID-022")
def test_a_bare_year_and_relative_dates_limit_the_scene(lib, monkeypatch):
    """回歸：「2023 dog」不限年份；「去年 海邊」不比對畫面。今天是 2026-01-02。"""
    from opagent_api import search

    m = lib
    m.sql(
        "update worker set capabilities = jsonb_set(capabilities,'{models}',jsonb_build_object('embed',CAST(:fp AS text)))",
        fp=FP,
    )
    days = {"y25.mp4": "2025-06-10", "y23.mp4": "2023-06-10", "dec.mp4": "2025-12-05", "week.mp4": "2025-12-24"}
    _index(m, [clip(n, d, ([1, 0],)) for n, d in days.items()] + [clip("去年精選/old.mp4", "2010-01-01")])
    asked = []
    monkeypatch.setattr(search, "query_vector", lambda st, q, space, **kw: asked.append(q) or [1, 0])
    for q, names, sent in (
        ("2023 beach", {"y23.mp4"}, "beach"),
        ("beach 2023", {"y23.mp4"}, "beach"),
        ("去年 海邊", {"y25.mp4", "dec.mp4", "week.mp4"}, "beach"),
        ("去年六月在海邊", {"y25.mp4"}, "beach"),
        ("上個月海邊", {"dec.mp4", "week.mp4"}, "beach"),
        ("上週 海邊", {"week.mp4"}, "beach"),
        ("今年 海邊", set(), "beach"),
        ("上個月", {"dec.mp4", "week.mp4"}, None),
        ("去年", {"y25.mp4", "dec.mp4", "week.mp4", "old.mp4"}, None),  # and the folder of that name
        ("2077 beach", set(), None),  # no year anyone has filmed in: a word, and the picture is not asked for it
    ):
        asked.clear()
        assert {v["name"] for v in _get(m, "/videos", q=q)["items"]} == names, q
        assert asked == ([sent] if sent else []), q
