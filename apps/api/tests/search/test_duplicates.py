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
