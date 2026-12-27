"""Duplicate groups (05 §2.2; 09b SRCH-DUP-001/002): exact = one asset at several locations, near = pHash or
embedding neighbours after `recluster`. Rows only — the API never reads photo files (invariant 1)."""

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_db.schema import engine_for
from opagent_worker.imaging import phash
from PIL import Image, ImageFilter
from sqlalchemy import text

FX = Path(__file__).resolve().parents[4] / "fixtures/photos/basic"


def _env(dsn):
    c = TestClient(create_app(dsn=dsn))
    c.post("/worker-api/v1/register", json={"worker_id": "w1", "roots": [{"alias": "photos", "mode": "rw"}]})
    src = c.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
    return c, src, engine_for(dsn)


def _asset(eng, src, aid, size, ph, locations, w=4000, h=3000):
    with eng.begin() as cx:
        cx.execute(
            text(
                "insert into asset(id, workspace_id, content_hash, size_bytes, width, height, phash)"
                " values (:a, 'default', :h, :s, :w, :ht, :p)"
            ),
            {"a": aid, "h": "h-" + aid, "s": size, "w": w, "ht": h, "p": ph},
        )
        for i, rel in enumerate(locations):
            cx.execute(
                text("insert into asset_location(id, asset_id, source_id, rel_path, size) values (:i, :a, :s, :r, :z)"),
                {"i": f"{aid}-{i}", "a": aid, "s": src, "r": rel, "z": size},
            )


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-001")
def test_dup_001_same_content_at_three_locations(embedded_pg):
    c, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1_000, "0f0f0f0f0f0f0f0f", ["a/x.jpg", "b/x.jpg", "c/x copy.jpg"])
    _asset(eng, src, "y", 5_000, "ffff0000ffff0000", ["a/y.jpg"])
    groups = c.get("/api/v1/duplicates").json()["groups"]
    g = [g for g in groups if g["reason"] == "hash"]
    assert len(g) == 1 and g[0]["reclaimable_bytes"] == 2 * 1_000
    assert sorted(m["rel_path"] for m in g[0]["members"]) == ["a/x.jpg", "b/x.jpg", "c/x copy.jpg"]
    assert g[0]["representative"]["asset_id"] == "x"
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("OUT-SOURCE-001")
@pytest.mark.parametrize("flow", ["trash", "cleanup", "person"])
@pytest.mark.parametrize("historical", [False, True])
def test_source_cannot_cross_machines_with_same_alias(embedded_pg, flow, historical):
    client, src, eng = _env(embedded_pg.dsn)
    roots = [{"alias": "photos", "mode": "rw"}]
    assert client.post("/worker-api/v1/register", json={"worker_id": "w2", "roots": roots}).is_success
    with eng.begin() as c:
        c.execute(
            text(
                "INSERT INTO source(id,workspace_id,worker_id,root_alias,include,exclude) "
                "SELECT 'also-photos',workspace_id,'w2',root_alias,include,exclude FROM source LIMIT 1"
            )
        )
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["x.jpg", "b.jpg", "c.jpg", "d.jpg"])
    _asset(eng, src, "y", 2000, "ffff0000ffff0000", ["y.jpg"])

    def relocate():
        with eng.begin() as c:
            c.execute(text("UPDATE asset_location SET source_id='also-photos' WHERE id IN ('x-2','x-3','y-0')"))

    if not historical:
        relocate()
    body = {}
    if flow == "trash":
        sid = client.post("/api/v1/selections", json={"asset_ids": ["x", "y"]}).json()["id"]
        route = f"/api/v1/selections/{sid}/trash"
    elif flow == "cleanup":
        group = client.get("/api/v1/duplicates").json()["groups"][0]
        route = "/api/v1/duplicates/cleanup-plan"
        body = {"group_ids": [group["group_id"]]}
    else:
        consent = {"consent": True, "consent_text_version": "faces-v1"}
        assert client.post("/api/v1/faces/enable", json=consent, headers={"X-OPA-UI": "1"}).is_success
        route = "/api/v1/faces/plan-by-person"
        body = {"target": {"root_alias": "photos", "sub_path": "people"}, "path_template": "{person}/{stem}{ext}"}
    response = client.post(route, json=body)
    if historical:
        assert response.is_success, response.text
        relocate()
        response = client.post(f"/api/v1/output-plans/{response.json()['plan_id']}/approve", json={})
    assert response.status_code == 409, response.text
    assert response.json()["code"] == ("SELECTION_CHANGED" if historical else "MULTIPLE_WORKERS")
    with eng.begin() as c:
        assert c.scalar(text("SELECT count(*) FROM worker_task WHERE kind='apply'")) == 0
        assert c.scalar(text("SELECT count(*) FROM output_plan WHERE status='draft'")) == int(historical)
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("OUT-SOURCE-001")
def test_old_trash_plan_rejects_an_ambiguous_same_hash_and_relative_path(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["same.jpg"])
    sid = client.post("/api/v1/selections", json={"asset_ids": ["x"]}).json()["id"]
    pid = client.post(f"/api/v1/selections/{sid}/trash").json()["plan_id"]
    roots = [{"alias": "photos", "mode": "rw"}]
    assert client.post("/worker-api/v1/register", json={"worker_id": "w2", "roots": roots}).is_success
    with eng.begin() as c:
        c.execute(
            text(
                "INSERT INTO source(id,workspace_id,worker_id,root_alias,include,exclude) "
                "SELECT 'remote',workspace_id,'w2',root_alias,include,exclude FROM source LIMIT 1"
            )
        )
        c.execute(
            text(
                "INSERT INTO asset_location(id,asset_id,source_id,rel_path,size) "
                "VALUES('remote-x','x','remote','same.jpg',1000)"
            )
        )
    result = client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    assert result.status_code == 409 and result.json()["code"] == "SELECTION_CHANGED"
    with eng.begin() as c:
        assert c.scalar(text("SELECT count(*) FROM worker_task WHERE kind='apply'")) == 0
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("OUT-SOURCE-002")
def test_person_folder_plan_requires_current_opt_in_and_source_scope(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    other = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": "elsewhere"}).json()["id"]
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["x.jpg"])
    _asset(eng, other, "y", 2000, "ffff0000ffff0000", ["elsewhere/y.jpg"])
    route = "/api/v1/faces/plan-by-person"
    body = {"target": {"root_alias": "photos", "sub_path": "people"}, "path_template": "{person}/{stem}{ext}"}
    denied = client.post(route, json=body)
    assert denied.status_code == 409 and denied.json()["code"] == "FACES_DISABLED"
    consent = {"consent": True, "consent_text_version": "faces-v1", "sources": [src]}
    assert client.post("/api/v1/faces/enable", json=consent, headers={"X-OPA-UI": "1"}).is_success
    created = client.post(route, json=body)
    assert created.is_success, created.text
    pid = created.json()["plan_id"]
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert [a["asset_id"] for a in plan["actions"]] == ["x"]
    consent["sources"] = [other]
    assert client.post("/api/v1/faces/enable", json=consent, headers={"X-OPA-UI": "1"}).is_success
    denied = client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    assert denied.status_code == 409 and denied.json()["code"] == "SELECTION_CHANGED"
    eng.dispose()


def _variant(img, kind):
    if kind == "scaled":
        out = img.resize((img.width // 2, img.height // 2))
    elif kind == "recompressed":
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=35)
        out = Image.open(io.BytesIO(buf.getvalue()))
    elif kind == "cropped":
        dx, dy = img.width // 25, img.height // 25
        out = img.crop((dx, dy, img.width - dx, img.height - dy))
    else:
        out = img.filter(ImageFilter.GaussianBlur(0.6))
    return phash(out)


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-002")
def test_dup_002_near_duplicates_group_and_different_photos_do_not(embedded_pg):
    c, src, eng = _env(embedded_pg.dsn)
    base = Image.open(FX / "IMG_0001.jpg").convert("RGB")
    other = Image.open(FX / "IMG_0007.jpg").convert("RGB")
    _asset(eng, src, "orig", 9_000, phash(base), ["orig.jpg"], 4000, 3000)
    for i, kind in enumerate(["scaled", "recompressed", "cropped", "blurred"]):
        _asset(eng, src, kind, 3_000 + i, _variant(base, kind), [f"{kind}.jpg"], 2000, 1500)
    _asset(eng, src, "other", 8_000, phash(other), ["other.jpg"])
    r = c.post("/api/v1/duplicates/recluster")
    assert r.status_code in (200, 202), r.text
    near = [g for g in c.get("/api/v1/duplicates").json()["groups"] if g["reason"] == "near"]
    assert len(near) == 1
    assert sorted(m["asset_id"] for m in near[0]["members"]) == ["blurred", "cropped", "orig", "recompressed", "scaled"]
    assert near[0]["representative"]["asset_id"] == "orig"  # highest resolution (SRCH-DUP-003)
    assert near[0]["reclaimable_bytes"] == sum(3_000 + i for i in range(4))
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-011")
def test_trash_011_chosen_photos_go_to_the_trash_through_a_plan(embedded_pg):
    """The user approved 「移到垃圾桶」 in the viewer (2026-11-12): chosen photos become a draft plan that moves each
    of their files to its own root's .opagent-trash/ once approved, and can be undone (invariant 3). Nothing moves
    before approval."""
    c, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1_000, "0f0f0f0f0f0f0f0f", ["a/x.jpg", "b/x copy.jpg"])
    _asset(eng, src, "y", 2_000, "ffff0000ffff0000", ["a/y.jpg"])
    _asset(eng, src, "z", 3_000, "00ff00ff00ff00ff", ["a/z.jpg"])
    sid = c.post("/api/v1/selections", json={"asset_ids": ["x", "y"]}).json()["id"]
    r = c.post(f"/api/v1/selections/{sid}/trash")
    assert r.status_code == 200, r.text
    plan = c.get(f"/api/v1/output-plans/{r.json()['plan_id']}").json()
    assert plan["status"] == "draft" and plan["summary"]["trash"] == 3
    acts = plan["actions"]
    assert {a["action"] for a in acts} == {"trash"} and {a["src_rel"] for a in acts} == {
        "a/x.jpg",
        "b/x copy.jpg",
        "a/y.jpg",
    }
    assert all(a["dst_alias"] == a["src_alias"] for a in acts)  # into its own root's trash
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-012")
def test_trash_012_a_read_only_folder_says_so_instead(embedded_pg):
    """A photo in a read-only folder cannot go to the trash: the plan is refused with the reason, never turned into
    another action (TRASH-004)."""
    c = TestClient(create_app(dsn=embedded_pg.dsn))
    c.post("/worker-api/v1/register", json={"worker_id": "w1", "roots": [{"alias": "photos", "mode": "ro"}]})
    src = c.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
    eng = engine_for(embedded_pg.dsn)
    _asset(eng, src, "x", 1_000, "0f0f0f0f0f0f0f0f", ["a/x.jpg"])
    sid = c.post("/api/v1/selections", json={"asset_ids": ["x"]}).json()["id"]
    r = c.post(f"/api/v1/selections/{sid}/trash")
    assert r.status_code == 409 and r.json()["code"] == "FS_NOT_WRITABLE" and r.json().get("roots") == ["photos"]
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-012")
def test_srch_dup_012_every_member_says_which_folder_it_is_in(embedded_pg):
    """The page opens the folder of a copy: it needs the root, and a file that is still there."""
    c, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1_000, "0f0f0f0f0f0f0f0f", ["a/x.jpg", "b/x.jpg"])
    _asset(eng, src, "y", 5_000, "0f0f0f0f0f0f0f0e", ["a/gone.jpg", "z/y.jpg"])
    with eng.begin() as cx:
        cx.execute(text("update asset_location set missing = true where rel_path = 'a/gone.jpg'"))
        cx.execute(text("insert into duplicate_member(group_id, asset_id) values ('g','x'), ('g','y')"))
    groups = {g["reason"]: g["members"] for g in c.get("/api/v1/duplicates").json()["groups"]}
    assert {(m["root_alias"], m["rel_path"]) for m in groups["hash"]} == {("photos", "a/x.jpg"), ("photos", "b/x.jpg")}
    assert {(m["root_alias"], m["rel_path"]) for m in groups["near"]} == {("photos", "a/x.jpg"), ("photos", "z/y.jpg")}
    eng.dispose()


def _actions(eng, pid):
    with eng.begin() as c:
        return (
            c.execute(text("SELECT src_rel FROM output_action WHERE plan_id=:p ORDER BY src_rel"), {"p": pid})
            .scalars()
            .all()
        )


def _two_groups(client, src, eng):
    """x is in two places, and y is a smaller copy that is in two places as well."""
    assert client.post(
        "/worker-api/v1/register", json={"worker_id": "w1", "roots": [{"alias": "photos", "mode": "rw"}]}
    ).is_success
    _asset(eng, src, "x", 2000, "0f0f0f0f0f0f0f0f", ["x1.jpg", "x2.jpg"])
    _asset(eng, src, "y", 1000, "0f0f0f0f0f0f0f0e", ["y1.jpg", "y2.jpg"], w=800, h=600)
    client.post("/api/v1/duplicates/recluster", json={})
    groups = client.get("/api/v1/duplicates").json()["groups"]
    assert sorted(g["reason"] for g in groups) == ["hash", "hash", "near"]
    return groups


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-014")
def test_srch_dup_014_a_file_in_two_groups_is_moved_once(embedded_pg):
    """回歸：同一張照片在「完全相同」與「近似」兩組，全選後同一個檔案排了兩次。"""
    client, src, eng = _env(embedded_pg.dsn)
    groups = _two_groups(client, src, eng)
    r = client.post("/api/v1/duplicates/cleanup-plan", json={"group_ids": [g["group_id"] for g in groups]}).json()
    assert _actions(eng, r["plan_id"]) == ["x2.jpg", "y1.jpg", "y2.jpg"] and r["trash"] == 3
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-015")
def test_srch_dup_015_the_person_chooses_which_one_stays(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    groups = _two_groups(client, src, eng)
    near = next(g for g in groups if g["reason"] == "near")["group_id"]
    exact = next(g for g in groups if g["reason"] == "hash" and g["members"][0]["asset_id"] == "x")["group_id"]
    url = "/api/v1/duplicates/cleanup-plan"
    r = client.post(url, json={"group_ids": [near], "keep": {near: "y"}}).json()
    assert _actions(eng, r["plan_id"]) == ["x1.jpg", "x2.jpg"]
    r = client.post(url, json={"group_ids": [exact], "keep": {exact: f"{src}/x2.jpg"}}).json()
    assert _actions(eng, r["plan_id"]) == ["x1.jpg"]
    for keep in ({near: "nobody"}, {exact: f"{src}/gone.jpg"}, {"other": "x"}):  # never a group with nothing kept
        r = client.post(url, json={"group_ids": [near, exact], "keep": keep})
        assert r.status_code == 409 and r.json()["code"] == "SELECTION_CHANGED", r.text
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-016")
def test_srch_dup_016_a_near_copy_says_every_place_it_is_in(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    near = next(g for g in _two_groups(client, src, eng) if g["reason"] == "near")
    where = {m["asset_id"]: m["locations"] for m in near["members"]}
    assert where["y"] == [{"root_alias": "photos", "rel_path": f"y{i}.jpg"} for i in (1, 2)]
    with eng.begin() as c:
        c.execute(text("UPDATE asset_location SET missing=true WHERE rel_path='y1.jpg'"))
    near = next(g for g in client.get("/api/v1/duplicates").json()["groups"] if g["reason"] == "near")
    assert {m["asset_id"]: m["locations"] for m in near["members"]}["y"] == [
        {"root_alias": "photos", "rel_path": "y2.jpg"}
    ]
    eng.dispose()


def _task(client, kind):
    r = client.post("/worker-api/v1/lease", json={"worker_id": "w1", "only_kinds": [kind]})
    return r.json() if r.status_code == 200 and r.content else None


def _plan(client, groups, **keep):
    body = {"group_ids": [g["group_id"] for g in groups], "keep": keep}
    return client.post("/api/v1/duplicates/cleanup-plan", json=body).json()["plan_id"]


def _apply(client, pid):
    """Approve, and do as the worker does: everything the plan names goes."""
    r = client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    assert r.status_code == 200, r.text
    t = _task(client, "apply")
    rows = [{"action_id": a["action_id"], "status": "done", "dst_rel": a["src_rel"]} for a in t["payload"]["actions"]]
    done = client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})
    assert done.status_code == 200, done.text
    return t


@pytest.mark.integration
@pytest.mark.tc("TRASH-024")
def test_trash_024_every_action_names_the_copy_that_stays(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    groups = _two_groups(client, src, eng)
    exact = next(g for g in groups if g["reason"] == "hash" and g["members"][0]["asset_id"] == "x")["group_id"]
    pid = _plan(client, groups, **{exact: f"{src}/x2.jpg"})  # x1 goes, so it is not what y's copies are kept for
    acts = {a["src_rel"]: a["payload"]["keep"] for a in _apply(client, pid)["payload"]["actions"]}
    assert acts == {n: {"alias": "photos", "rel": "x2.jpg", "hash": "h-x"} for n in ("x1.jpg", "y1.jpg", "y2.jpg")}
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-025")
def test_trash_025_two_plans_that_keep_opposite_copies_cannot_both_run(embedded_pg):
    """回歸：兩份方向相反的草稿都能核准，照片在圖庫裡一份都不剩。"""
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a.jpg", "b.jpg"])
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    keep_a, keep_b = _plan(client, [g]), _plan(client, [g], **{g["group_id"]: f"{src}/b.jpg"})
    _apply(client, keep_b)
    r = client.post(f"/api/v1/output-plans/{keep_a}/approve", json={})
    assert r.status_code == 409 and r.json()["code"] == "KEPT_COPY_MISSING", r.text
    assert _task(client, "apply") is None
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-025")
def test_trash_025_a_draft_from_before_names_no_copy_and_is_made_again(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a.jpg", "b.jpg"])
    pid = _plan(client, client.get("/api/v1/duplicates").json()["groups"])
    with eng.begin() as c:
        c.execute(text("UPDATE output_action SET payload=NULL"))
    r = client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    assert r.status_code == 409 and r.json()["code"] == "KEPT_COPY_MISSING", r.text
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-026")
def test_trash_026_what_went_to_the_trash_is_no_duplicate_until_it_is_back(embedded_pg):
    """回歸：清理完，同一組還列在頁面上，也還能選已在垃圾桶的那張來保留。"""
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a.jpg", "b.jpg"])
    listed = client.get("/api/v1/duplicates").json()["groups"]
    pid = _plan(client, listed)
    _apply(client, pid)
    assert client.get("/api/v1/duplicates").json()["groups"] == []
    r = client.post(f"/api/v1/output-plans/{pid}/undo", headers={"X-OPA-UI": "1"})
    assert r.status_code == 200, r.text
    t = _task(client, "undo")
    rows = [{"action_id": a, "status": "undone"} for a in t["payload"]["action_ids"]]
    client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})
    assert client.get("/api/v1/duplicates").json()["groups"] == listed
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-026")
def test_trash_026_a_near_copy_in_the_trash_leaves_its_group(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 2000, "0f0f0f0f0f0f0f0f", ["x.jpg"])
    _asset(eng, src, "y", 1000, "0f0f0f0f0f0f0f0e", ["y.jpg"], w=800, h=600)
    client.post("/api/v1/duplicates/recluster", json={})
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    _apply(client, _plan(client, [g]))
    assert client.get("/api/v1/duplicates").json()["groups"] == []
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-024")
def test_srch_dup_024_one_file_in_two_folders_of_the_library_is_one_file(embedded_pg):
    """回歸：圖庫同時有「整個資料夾」與其中的子資料夾時，同一個檔案列成兩份，清單把唯一的一份寫成「多的」。"""
    client, src, eng = _env(embedded_pg.dsn)
    sub = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": "a"}).json()["id"]
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a/x.jpg", "b.jpg"])
    _asset(eng, src, "y", 1000, "ffff0000ffff0000", ["a/y.jpg"])
    with eng.begin() as c:
        for i, (a, r) in enumerate((("x", "a/x.jpg"), ("y", "a/y.jpg"))):
            c.execute(
                text("insert into asset_location(id,asset_id,source_id,rel_path,size) values (:i,:a,:s,:r,1000)"),
                {"i": f"n{i}", "a": a, "s": sub, "r": r},
            )
    [g] = client.get("/api/v1/duplicates").json()["groups"]  # y is one file: no duplicate
    assert sorted(m["rel_path"] for m in g["members"]) == ["a/x.jpg", "b.jpg"]
    pid = _plan(client, [g])
    assert _actions(eng, pid) == ["b.jpg"]
    _apply(client, pid)
    assert client.get("/api/v1/duplicates").json()["groups"] == []
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-024")
def test_srch_dup_024_a_folder_added_under_two_names_is_one_file(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    roots = [{"alias": "photos", "mode": "rw"}, {"alias": "trip", "mode": "rw", "within": "photos", "within_rel": "a"}]
    client.post("/worker-api/v1/register", json={"worker_id": "w1", "roots": roots})
    other = client.post("/api/v1/sources", json={"root_alias": "trip", "sub_path": ""}).json()["id"]
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a/x.jpg"])
    with eng.begin() as c:
        c.execute(
            text("insert into asset_location(id,asset_id,source_id,rel_path,size) values ('n','x',:s,'x.jpg',1000)"),
            {"s": other},
        )
    assert client.get("/api/v1/duplicates").json()["groups"] == []
    eng.dispose()


def _near_three(client, src, eng):
    """y and z are near copies of x, and not of each other (12 bits apart)."""
    _asset(eng, src, "x", 3000, "0f0f0f0f0f0f0f0f", ["x.jpg"])
    _asset(eng, src, "y", 2000, "0f0f0f0f0f0f0f30", ["y.jpg"], w=800, h=600)
    _asset(eng, src, "z", 1000, "300f0f0f0f0f0f0f", ["z.jpg"], w=400, h=300)
    client.post("/api/v1/duplicates/recluster", json={})
    return client.get("/api/v1/duplicates").json()["groups"]


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-025")
def test_srch_dup_025_only_a_near_copy_of_the_one_that_stays_goes(embedded_pg):
    """回歸：改留另一張，或組裡的中心已不在時，會移走和保留的那張並不相近的照片。"""
    client, src, eng = _env(embedded_pg.dsn)
    [g] = _near_three(client, src, eng)
    assert {m["asset_id"]: sorted(m["near"]) for m in g["members"]} == {"x": ["y", "z"], "y": ["x"], "z": ["x"]}
    assert _actions(eng, _plan(client, [g], **{g["group_id"]: "y"})) == ["x.jpg"]  # z is no copy of y
    with eng.begin() as c:
        c.execute(text("UPDATE asset_location SET missing=true WHERE rel_path='x.jpg'"))
    assert client.get("/api/v1/duplicates").json()["groups"] == []
    client.post("/api/v1/duplicates/recluster", json={})  # what is gone is no centre either
    assert client.get("/api/v1/duplicates").json()["groups"] == []
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-026")
def test_srch_dup_026_a_photo_kept_for_another_one_stays(embedded_pg):
    """回歸：第一次清理留 x 移走 y，第二次又因為更大的 z 移走 x，y 與 z 並不相近，那張照片就不見了。"""
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 3000, "0f0f0f0f0f0f0f0f", ["x.jpg"])
    _asset(eng, src, "y", 2000, "0f0f0f0f0f0f0f30", ["y.jpg"], w=800, h=600)
    client.post("/api/v1/duplicates/recluster", json={})
    first = _plan(client, client.get("/api/v1/duplicates").json()["groups"])
    _apply(client, first)
    _asset(eng, src, "z", 9000, "300f0f0f0f0f0f0f", ["z.jpg"], w=8000, h=6000)
    client.post("/api/v1/duplicates/recluster", json={})
    assert client.get("/api/v1/duplicates").json()["groups"] == []  # nothing here may go
    r = client.post(f"/api/v1/output-plans/{first}/undo", headers={"X-OPA-UI": "1"})
    assert r.status_code == 200
    t = _task(client, "undo")
    rows = [{"action_id": a, "status": "undone"} for a in t["payload"]["action_ids"]]
    client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})
    [g] = client.get("/api/v1/duplicates").json()["groups"]  # y is back: x is nobody's only copy any more
    assert g["representative"]["asset_id"] == "z"
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-026")
def test_srch_dup_026_a_draft_made_before_that_cannot_be_approved(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 3000, "0f0f0f0f0f0f0f0f", ["x.jpg"])
    _asset(eng, src, "y", 2000, "0f0f0f0f0f0f0f30", ["y.jpg"], w=800, h=600)
    client.post("/api/v1/duplicates/recluster", json={})
    first = _plan(client, client.get("/api/v1/duplicates").json()["groups"])
    _asset(eng, src, "z", 9000, "300f0f0f0f0f0f0f", ["z.jpg"], w=8000, h=6000)
    client.post("/api/v1/duplicates/recluster", json={})
    second = _plan(client, client.get("/api/v1/duplicates").json()["groups"])  # keeps z, moves x
    assert _actions(eng, second) == ["x.jpg"]
    _apply(client, first)
    r = client.post(f"/api/v1/output-plans/{second}/approve", json={})
    assert r.status_code == 409 and r.json()["code"] == "SELECTION_CHANGED", r.text
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-030")
def test_trash_030_a_kept_copy_the_worker_did_not_find_is_no_choice_any_more(embedded_pg):
    """回歸：要保留的那張在 app 外被刪掉後，重新產生的計畫每次都再選它，每次都失敗。"""
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a.jpg", "b.jpg", "c.jpg"])
    pid = _plan(client, client.get("/api/v1/duplicates").json()["groups"])
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    t = _task(client, "apply")
    rows = [
        {"action_id": a["action_id"], "status": "failed", "error": "KEPT_COPY_MISSING"} for a in t["payload"]["actions"]
    ]
    client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    assert [m["rel_path"] for m in g["members"]] == ["b.jpg", "c.jpg"]
    assert _actions(eng, _plan(client, [g])) == ["c.jpg"]
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-031")
def test_trash_031_only_what_a_report_changed_is_marked(embedded_pg):
    """回歸：重試復原時，把別的計畫剛移走的檔案又標成在圖庫裡。"""
    client, src, eng = _env(embedded_pg.dsn)
    again = {"worker_id": "w1", "output_replay": True, "roots": [{"alias": "photos", "mode": "rw"}]}
    assert client.post("/worker-api/v1/register", json=again).is_success
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a.jpg", "b.jpg", "c.jpg"])
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    first = _plan(client, [g])  # b and c go
    _apply(client, first)

    def undo(retry, outcome):
        url = f"/api/v1/output-plans/{first}/undo" + ("/retry" if retry else "")
        r = client.post(url, headers={"X-OPA-UI": "1"})
        assert r.status_code == 200, r.text
        t = _task(client, "undo")
        names = dict(zip(_ids(eng, first), ("b.jpg", "c.jpg"), strict=True))
        rows = [{"action_id": a, **outcome[names[a]]} for a in t["payload"]["action_ids"]]
        client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})

    blocked = {"status": "conflict", "error": "UNDO_SOURCE_OCCUPIED"}
    undo(False, {"b.jpg": {"status": "undone"}, "c.jpg": blocked})  # b is back, c is not
    _apply(client, _plan(client, client.get("/api/v1/duplicates").json()["groups"]))  # b goes again
    undo(True, {"b.jpg": {"status": "undone"}, "c.jpg": {"status": "undone"}})
    with eng.begin() as c:
        there = c.execute(text("SELECT rel_path FROM asset_location WHERE NOT missing ORDER BY 1")).scalars().all()
    assert there == ["a.jpg", "c.jpg"]
    eng.dispose()


def _ids(eng, pid):
    with eng.begin() as c:
        return (
            c.execute(text("SELECT id FROM output_action WHERE plan_id=:p ORDER BY src_rel"), {"p": pid})
            .scalars()
            .all()
        )


def _again_in(eng, sid, aid, rel, lid):
    with eng.begin() as c:
        c.execute(
            text("insert into asset_location(id,asset_id,source_id,rel_path,size) values (:l,:a,:s,:r,1000)"),
            {"l": lid, "a": aid, "s": sid, "r": rel},
        )


def _overlapping(client):
    roots = [{"alias": "photos", "mode": "rw"}, {"alias": "trip", "mode": "rw", "within": "photos", "within_rel": "a"}]
    body = {"worker_id": "w1", "output_replay": True, "roots": roots}
    assert client.post("/worker-api/v1/register", json=body).is_success
    return client.post("/api/v1/sources", json={"root_alias": "trip", "sub_path": ""}).json()["id"]


def _there(eng):
    q = "SELECT s.root_alias || ':' || l.rel_path FROM asset_location l JOIN source s ON s.id=l.source_id WHERE NOT l.missing ORDER BY 1"
    with eng.begin() as c:
        return c.execute(text(q)).scalars().all()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-028")
def test_srch_dup_028_the_letter_case_of_a_path_does_not_make_two_files(embedded_pg):
    """回歸：Windows 上資料夾 a 改名為 A，只重新掃描了外層，同一個檔案又列成兩份。"""
    client, src, eng = _env(embedded_pg.dsn)
    inner = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": "a"}).json()["id"]
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["A/x.jpg"])
    _again_in(eng, inner, "x", "a/x.jpg", "n")
    assert client.get("/api/v1/duplicates").json()["groups"] == []
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-028")
def test_srch_dup_028_what_an_older_scan_found_in_a_system_trash_is_no_copy(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["$RECYCLE.BIN/S-1/$R1.jpg", "2024/a.jpg"])
    _asset(eng, src, "y", 1000, "ffff0000ffff0000", ["#recycle/y.jpg", "2024/y.jpg", "2025/y.jpg"])
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    assert [m["rel_path"] for m in g["members"]] == ["2024/y.jpg", "2025/y.jpg"]
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-033")
def test_trash_033_a_file_is_marked_under_every_name_it_has(embedded_pg):
    """回歸：同一個檔案從兩個資料夾看得到，移走後只標記了一個名字，另一個還當它在。"""
    client, src, eng = _env(embedded_pg.dsn)
    trip = _overlapping(client)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a/x.jpg", "b.jpg"])
    _again_in(eng, trip, "x", "x.jpg", "n")
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    pid = _plan(client, [g], **{g["group_id"]: f"{src}/b.jpg"})
    _apply(client, pid)
    assert _there(eng) == ["photos:b.jpg"]
    assert client.post(f"/api/v1/output-plans/{pid}/undo", headers={"X-OPA-UI": "1"}).status_code == 200
    t = _task(client, "undo")
    rows = [{"action_id": a, "status": "undone"} for a in t["payload"]["action_ids"]]
    client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})
    assert _there(eng) == ["photos:a/x.jpg", "photos:b.jpg", "trip:x.jpg"]
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("TRASH-033")
def test_trash_033_another_photo_in_that_place_is_not_marked(embedded_pg):
    """回歸：保留的那張被編輯過並重新掃描後，worker 說找不到原來那張，編輯過的這張卻被標成不在。"""
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["a.jpg", "b.jpg"])
    pid = _plan(client, client.get("/api/v1/duplicates").json()["groups"])
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    t = _task(client, "apply")
    _asset(eng, src, "edited", 1000, "ffff0000ffff0000", [])
    with eng.begin() as c:
        c.execute(text("UPDATE asset_location SET asset_id='edited' WHERE rel_path='a.jpg'"))
    [a] = t["payload"]["actions"]
    rows = [{"action_id": a["action_id"], "status": "failed", "error": "KEPT_COPY_MISSING"}]
    client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})
    assert _there(eng) == ["photos:a.jpg", "photos:b.jpg"]
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-025")
def test_srch_dup_025_a_choice_that_moves_nothing_says_so(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    _near_three(client, src, eng)
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    _apply(client, _plan(client, [g]))  # keeps x for y and z
    _asset(eng, src, "w", 9000, "0f0f0f0f0f0f0f0f", ["w.jpg"], w=8000, h=6000)
    client.post("/api/v1/duplicates/recluster", json={})
    body = {"group_ids": [m["group_id"] for m in _raw_groups(eng)]}
    r = client.post("/api/v1/duplicates/cleanup-plan", json=body)
    assert r.status_code == 404, r.text  # x is held for y and z: the group is not offered
    eng.dispose()


def _raw_groups(eng):
    with eng.begin() as c:
        return [dict(r._mapping) for r in c.execute(text("SELECT DISTINCT group_id FROM duplicate_member"))]


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-025")
def test_srch_dup_025_the_image_vector_has_its_say_for_another_choice_too(embedded_pg):
    client, src, eng = _env(embedded_pg.dsn)
    for a, size in (("x", 3000), ("y", 2000), ("z", 1000)):  # the same hash; y and z are different pictures
        _asset(eng, src, a, size, "0f0f0f0f0f0f0f0f", [f"{a}.jpg"], w=size, h=size)
    with eng.begin() as c:
        new = "insert into embedding_space(model_key, fingerprint, dim, modality, status)"
        sid = c.execute(text(new + " values ('m','f',2,'image','active') returning id")).scalar()
        for a, v in (("x", "[0.7071,0.7071]"), ("y", "[0.9063,0.4226]"), ("z", "[0.4226,0.9063]")):
            c.execute(
                text("insert into asset_embedding(asset_id, space_id, vec) values (:a, :s, CAST(:v AS vector))"),
                {"a": a, "s": sid, "v": v},
            )
    client.post("/api/v1/duplicates/recluster", json={})
    [g] = client.get("/api/v1/duplicates").json()["groups"]
    assert {m["asset_id"]: sorted(m["near"]) for m in g["members"]} == {"x": ["y", "z"], "y": ["x"], "z": ["x"]}
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("OUT-EXE-041")
@pytest.mark.parametrize("kind", ["cleanup", "organize"])
def test_out_exe_041_a_plan_of_any_size_can_report(embedded_pg, kind):
    """回歸：超過 65,535 個檔案的計畫，worker 做完卻回報不了，永遠停在「整理中」。"""
    client, src, eng = _env(embedded_pg.dsn)
    n = 66_000
    _asset(eng, src, "x", 1000, "0f0f0f0f0f0f0f0f", ["keep.jpg"])
    op = "trash" if kind == "cleanup" else "copy"
    with eng.begin() as c:
        c.execute(
            text("insert into job(id,workspace_id,kind,status,params) values ('j','default',:k,'applying','{}')"),
            {"k": kind},
        )
        c.execute(text("insert into output_plan(id,job_id,status,summary) values ('p','j','applying','{}')"))
        c.execute(
            text(
                "insert into output_action(id,plan_id,seq,asset_id,action,src_alias,src_rel,dst_alias,dst_rel,src_hash,payload)"
                " select 'a'||i,'p',i,'x',:op,'photos',i||'.jpg','photos',i||'.jpg','h-x',"
                ' CAST(\'{"keep":{"alias":"photos","rel":"keep.jpg","hash":"h-x"}}\' AS jsonb) from generate_series(1,:n) i'
            ),
            {"op": op, "n": n},
        )
        c.execute(
            text(
                "insert into asset_location(id,asset_id,source_id,rel_path,size)"
                " select 'l'||i,'x',:s,i||'.jpg',1 from generate_series(1,:n) i"
            ),
            {"s": src, "n": n},
        )
        c.execute(
            text(
                "insert into worker_task(id,kind,job_id,worker_id,status,payload)"
                " values ('t','apply','j','w1','pending','{\"plan_id\":\"p\",\"actions\":[]}')"
            )
        )
    t = _task(client, "apply")
    rows = [{"action_id": f"a{i}", "status": "done", "dst_rel": f"{i}.jpg"} for i in range(1, n + 1)]
    r = client.post(f"/worker-api/v1/tasks/{t['id']}/complete", json={"ok": True, "result": {"results": rows}})
    assert r.status_code == 200, r.text[:300]
    with eng.begin() as c:
        assert c.execute(text("SELECT status FROM output_plan")).scalar() == "applied"
        there = c.execute(text("SELECT count(*) FROM asset_location WHERE NOT missing")).scalar()
    assert there == (1 if kind == "cleanup" else n + 1)
    eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("SRCH-DUP-026")
def test_srch_dup_026_the_page_and_the_worker_agree_on_what_stays(embedded_pg):
    """回歸：移走的那張後來又加回圖庫時，頁面列為可以清理，worker 每次都拒絕。"""
    client, src, eng = _env(embedded_pg.dsn)
    _asset(eng, src, "x", 3000, "0f0f0f0f0f0f0f0f", ["x.jpg"])
    _asset(eng, src, "y", 2000, "0f0f0f0f0f0f0f30", ["y.jpg"], w=800, h=600)
    client.post("/api/v1/duplicates/recluster", json={})
    _apply(client, _plan(client, client.get("/api/v1/duplicates").json()["groups"]))
    _again_in(eng, src, "y", "again/y.jpg", "n")
    _asset(eng, src, "z", 9000, "300f0f0f0f0f0f0f", ["z.jpg"], w=8000, h=6000)
    client.post("/api/v1/duplicates/recluster", json={})
    held = [m for g in client.get("/api/v1/duplicates").json()["groups"] for m in g["members"] if m["asset_id"] == "x"]
    assert all(m["held"] for m in held)
    eng.dispose()
