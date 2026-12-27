"""Selections are query handles, not ID lists (10 §6, 02 §5.1 `/selections`); batch actions on them write reviews
or produce an output plan for approval (backs E2E-SEL-001/002)."""

import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_worker.agent import WorkerAgent

FX = Path(__file__).resolve().parents[4] / "fixtures/photos/basic"


@pytest.fixture
def lib(embedded_pg, sandbox_tree, tmp_path):
    for f in sorted(FX.glob("*.jpg"))[:6]:
        shutil.copyfile(f, sandbox_tree.photos / f.name)
    client = TestClient(create_app(dsn=embedded_pg.dsn))
    w = WorkerAgent(client, roots=sandbox_tree.roots, home=tmp_path / "w")
    w.register()
    src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
    client.post(f"/api/v1/sources/{src}/scan")
    while w.run_once():
        pass
    return client, w, sandbox_tree


@pytest.mark.integration
def test_select_all_results_is_a_query_handle(lib):
    client, _, _ = lib
    r = client.post("/api/v1/selections", json={"query": {"q": None, "filters": {"taken_from": "2023-01-01"}}})
    assert r.status_code == 201, r.text
    sel = r.json()
    assert sel["count"] == client.post("/api/v1/search", json={"filters": {"taken_from": "2023-01-01"}}).json()["total"]
    assert sel["count"] == 6 and "asset_ids" not in sel
    # an explicit range selection (Shift+click) is the other kind of handle
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:2]
    two = client.post("/api/v1/selections", json={"asset_ids": ids}).json()
    assert two["count"] == 2
    assert client.post("/api/v1/selections", json={}).status_code == 422


@pytest.mark.integration
def test_batch_category_and_tags_become_corrections(lib):
    client, _, _ = lib
    sel = client.post("/api/v1/selections", json={"query": {}}).json()
    r = client.post(f"/api/v1/selections/{sel['id']}/labels", json={"category": "pets", "tags": ["貓"]})
    assert r.status_code == 200 and r.json()["updated"] == 6
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]]
    for aid in ids:
        assert client.get(f"/api/v1/assets/{aid}").json()["human_label"]["category"] == "pets"


@pytest.mark.integration
def test_batch_move_to_folder_produces_a_plan_for_approval(lib):
    client, w, tree = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:3]
    sel = client.post("/api/v1/selections", json={"asset_ids": ids}).json()
    r = client.post(
        f"/api/v1/selections/{sel['id']}/organize", json={"target": {"root_alias": "sorted", "sub_path": "picked"}}
    )
    assert r.status_code == 201, r.text
    plan = client.get(f"/api/v1/output-plans/{r.json()['plan_id']}").json()
    assert plan["status"] == "draft" and len(plan["actions"]) == 3  # nothing touched before approval (invariant 5)
    assert all(a["action"] == "copy" and a["dst_rel"].startswith("picked/") for a in plan["actions"])
    assert not (tree.sorted / "picked").exists()
    client.post(f"/api/v1/output-plans/{plan['id']}/approve", json={})
    while w.run_once():
        pass
    assert len(list((tree.sorted / "picked").iterdir())) == 3


@pytest.mark.integration
@pytest.mark.tc("COL-021")
def test_col_021_everything_but_the_photos_taken_back_out(lib):
    """Ctrl+A on the timeline (audit round 52): the whole library as a query, minus the photos un-ticked after it."""
    client, _, _ = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={"limit": 10}).json()["items"]]
    r = client.post("/api/v1/selections", json={"query": {"collapse_duplicates": False}, "exclude": ids[:2]})
    assert r.status_code == 201, r.text
    assert r.json()["count"] == 4
    sid = r.json()["id"]
    alb = client.post("/api/v1/albums", json={"name": "全部"}).json()["id"]
    added = client.post(f"/api/v1/selections/{sid}/album", json={"album_id": alb}).json()["added"]
    assert len(added) == 4 and not set(ids[:2]) & set(added)


@pytest.mark.integration
@pytest.mark.tc("ACT-021")
def test_act_021_a_plan_from_the_selection_bar_is_in_activity(lib):
    """回歸 (audit rounds 128–129): a 複製到資料夾 plan made from the selection bar never showed in 活動's 最近完成; the
    依日期 plan made a minute later did. Both kinds of plan are listed, and so is the job, by its outcome."""
    client, _, _ = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:2]
    sel = client.post("/api/v1/selections", json={"asset_ids": ids}).json()
    r = client.post(
        f"/api/v1/selections/{sel['id']}/organize", json={"target": {"root_alias": "sorted", "sub_path": "picked"}}
    ).json()
    ops = client.get("/api/v1/operations", params={"status": "all"}).json()
    plan_ops = [o for o in ops if o["type"] == "output.plan" and o["subject"]["id"] == r["plan_id"]]
    job_ops = [o for o in ops if (o.get("subject") or {}).get("id") == r["job_id"]]
    assert plan_ops and plan_ops[0]["status"] == "succeeded"
    assert (
        job_ops and job_ops[0]["status"] == "succeeded" and job_ops[0]["subject"]["job_status"] == "awaiting_approval"
    )


@pytest.mark.integration
@pytest.mark.tc("ACT-022")
def test_act_022_a_plan_row_says_which_plan(lib):
    """回歸 (audit round 131): 活動 rows read only 「建立整理計畫 · 完成」, so two plans could not be told apart or
    opened. A plan job's row carries its plan, how many photos and where to."""
    client, _, _ = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:2]
    sel = client.post("/api/v1/selections", json={"asset_ids": ids}).json()
    r = client.post(
        f"/api/v1/selections/{sel['id']}/organize", json={"target": {"root_alias": "sorted", "sub_path": "picked"}}
    ).json()
    ops = client.get("/api/v1/operations", params={"status": "all"}).json()
    sub = next(o["subject"] for o in ops if (o.get("subject") or {}).get("id") == r["job_id"])
    assert sub["plan_id"] == r["plan_id"]
    assert sub["photos"] == 2
    assert sub["target"] == "sorted/picked"


@pytest.mark.integration
@pytest.mark.tc("ACT-027")
def test_act_027_a_plan_row_follows_the_plan(lib):
    """回歸 (UX audit 2026-12-21): 活動 kept 「整理計畫待核准 · 等你核准」 after the plan was discarded, because the row
    only knew the job. The row carries the plan's own status, so the page can drop the stale invitation."""
    client, _, _ = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:2]
    sel = client.post("/api/v1/selections", json={"asset_ids": ids}).json()
    r = client.post(
        f"/api/v1/selections/{sel['id']}/organize", json={"target": {"root_alias": "sorted", "sub_path": "picked"}}
    ).json()

    def plan_status() -> str:
        ops = client.get("/api/v1/operations", params={"status": "all"}).json()
        return next(o["subject"] for o in ops if (o.get("subject") or {}).get("id") == r["job_id"])["plan_status"]

    assert plan_status() == "draft"
    assert client.post(f"/api/v1/output-plans/{r['plan_id']}/discard").status_code == 200
    assert plan_status() == "discarded"  # the plan row itself stays a draft; the job's outcome says it was closed


@pytest.mark.integration
@pytest.mark.tc("ACT-028")
def test_act_028_a_job_without_a_plan_pointer_still_says_where_its_plan_stands(lib):
    """回歸 (UX audit 2026-12-22): a finished plan whose row came without `plan_status` was listed under both 「需要你」
    and 「最近完成」. Older jobs have no `plan_id`, and the row was built from that pointer alone; the plan is found by
    the job it belongs to. A pointer to a plan that is no longer there is not waiting for anyone either."""
    from opagent_db.schema import job
    from sqlalchemy import update

    client, w, _ = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:2]
    sel = client.post("/api/v1/selections", json={"asset_ids": ids}).json()
    r = client.post(
        f"/api/v1/selections/{sel['id']}/organize", json={"target": {"root_alias": "sorted", "sub_path": "picked"}}
    ).json()
    client.post(f"/api/v1/output-plans/{r['plan_id']}/approve", json={})
    while w.run_once():
        pass
    assert client.get(f"/api/v1/output-plans/{r['plan_id']}").json()["status"] == "applied"

    def row(pointer: str | None) -> dict:
        with client.app.state.opa.engine.begin() as c:
            c.execute(update(job).where(job.c.id == r["job_id"]).values(plan_id=pointer))
        ops = client.get("/api/v1/operations", params={"status": "all"}).json()
        return next(o["subject"] for o in ops if (o.get("subject") or {}).get("id") == r["job_id"])

    legacy = row(None)
    assert (legacy.get("plan_id"), legacy.get("plan_status")) == (r["plan_id"], "applied")
    assert (legacy["photos"], legacy["target"], legacy["plan_kind"]) == (2, "sorted/picked", "selection")
    gone = row("no-such-plan")
    assert (gone["plan_id"], gone.get("plan_status")) == ("no-such-plan", "discarded")


@pytest.mark.integration
@pytest.mark.tc("ACT-026")
def test_act_026_a_plan_row_says_what_kind_of_plan(lib):
    """回歸 (audit rounds 132–134): a 複製到資料夾 plan and a 依日期 plan read alike in 活動. A plan job's row says which
    kind it is: the preset it came from (a trash plan says trash; the fixture's roots are read-only)."""
    client, _, _ = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:2]
    sel = client.post("/api/v1/selections", json={"asset_ids": ids}).json()
    r = client.post(
        f"/api/v1/selections/{sel['id']}/organize", json={"target": {"root_alias": "sorted", "sub_path": "picked"}}
    ).json()
    ops = client.get("/api/v1/operations", params={"status": "all"}).json()
    kind = {
        o["subject"]["id"]: o["subject"].get("plan_kind") for o in ops if (o.get("subject") or {}).get("kind") == "job"
    }
    assert kind[r["job_id"]] == "selection"


def _tagged_photo(client):
    from opagent_api.labels import index_asset
    from opagent_db.schema import result
    from sqlalchemy import insert

    aid = client.post("/api/v1/search", json={}).json()["items"][0]["asset_id"]
    with client.app.state.opa.engine.begin() as c:
        c.execute(
            insert(result).values(
                id="source-model",
                asset_id=aid,
                task_config_hash="fixture",
                model_fingerprint="fixture",
                task_type="classify",
                category="food",
                confidence=0.97,
                tags=["scene.beach"],
            )
        )
        index_asset(c, aid)
    sid = client.post("/api/v1/selections", json={"asset_ids": [aid]}).json()["id"]
    return aid, f"/api/v1/selections/{sid}/labels"


def _indexed_photo(client, aid):
    return next(p for p in client.post("/api/v1/search", json={}).json()["items"] if p["asset_id"] == aid)


@pytest.mark.integration
@pytest.mark.tc("LABEL-001")
def test_batch_adds_to_each_existing_tag_set_and_keeps_aliases_unique(lib):
    """回歸：加標籤保留原有模型標籤與前一批人工標籤，別名只索引一次。"""
    client, _, _ = lib
    aid, url = _tagged_photo(client)
    assert client.post(url, json={"tags": ["animal.cat"]}).is_success
    assert set(_indexed_photo(client, aid)["tags"]) == {"scene.beach", "animal.cat"}
    assert client.post(url, json={"tags": ["貓", "animal.dog"]}).is_success
    assert sorted(_indexed_photo(client, aid)["tags"]) == ["animal.cat", "animal.dog", "scene.beach"]


@pytest.mark.integration
@pytest.mark.tc("LABEL-002")
def test_category_and_tags_are_independent_across_reindex_and_history_remains(lib):
    """回歸：改類別與加標籤交錯時，索引與整理採用同一份人工分類。"""
    from opagent_api.labels import index_asset
    from opagent_db.schema import review
    from sqlalchemy import select

    client, _, _ = lib
    aid, url = _tagged_photo(client)
    assert client.post(url, json={"category": "pets"}).is_success
    assert client.post(url, json={"tags": ["animal.cat"]}).is_success
    assert _indexed_photo(client, aid)["category"] == "pets"
    assert client.post(url, json={"category": "landscape"}).is_success
    with client.app.state.opa.engine.begin() as c:
        index_asset(c, aid)
        edits = c.execute(select(review.c.corrected).where(review.c.asset_id == aid)).scalars().all()
    assert {"category": "pets"} in edits and {"category": "landscape"} in edits
    photo = _indexed_photo(client, aid)
    assert photo["category"] == "landscape"
    assert set(photo["tags"]) == {"scene.beach", "animal.cat"}


@pytest.mark.integration
@pytest.mark.tc("LABEL-003")
def test_inline_replacement_and_explicit_clear_override_model_tags(lib):
    """回歸：個別指定標籤清單是替換，明確空清單必須能清空，不可回退到模型原值。"""
    client, _, _ = lib
    aid, url = _tagged_photo(client)
    inline = f"/api/v1/assets/{aid}/labels"
    assert client.patch(inline, json={"category": "pets", "tags": ["animal.dog"]}).is_success
    assert _indexed_photo(client, aid)["tags"] == ["animal.dog"]
    assert client.patch(inline, json={"category": "pets", "tags": []}).is_success
    assert _indexed_photo(client, aid)["tags"] == []
    assert client.post(url, json={"tags": ["animal.cat"]}).is_success
    assert _indexed_photo(client, aid)["tags"] == ["animal.cat"]


@pytest.mark.integration
@pytest.mark.tc("LABEL-004")
def test_batch_label_failure_rolls_back_prior_rows_and_each_photo_keeps_its_own_tags(lib, embedded_pg):
    """Two assets with different initial tags. A failure on asset two must not save anything on asset one."""
    from opagent_db.schema import engine_for, review
    from sqlalchemy import func, select, text
    from sqlalchemy.exc import DBAPIError

    client, _, _ = lib
    first, _ = _tagged_photo(client)
    second = next(
        a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"] if a["asset_id"] != first
    )
    inline = f"/api/v1/assets/{second}/labels"
    assert client.patch(inline, json={"category": "pets", "tags": ["animal.cat"]}).is_success
    sid = client.post("/api/v1/selections", json={"asset_ids": [first, second]}).json()["id"]
    url = f"/api/v1/selections/{sid}/labels"
    # the database refuses the second photo's review, however the rows are sent (LABEL-021)
    owner = engine_for(embedded_pg.dsn)
    with owner.begin() as c:
        c.execute(
            text(
                "CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN"
                f" IF NEW.asset_id = '{second}' THEN RAISE EXCEPTION 'second label failure'; END IF; RETURN NEW; END $$"
            )
        )
        c.execute(text("CREATE TRIGGER refuse BEFORE INSERT ON review FOR EACH ROW EXECUTE FUNCTION refuse()"))
    with pytest.raises(DBAPIError, match="second label failure"):
        client.post(url, json={"tags": ["animal.dog"]})
    with owner.begin() as c:
        c.execute(text("DROP TRIGGER refuse ON review"))
    owner.dispose()
    with client.app.state.opa.engine.begin() as c:
        assert c.execute(select(func.count()).select_from(review).where(review.c.reason == "batch")).scalar() == 0
    assert _indexed_photo(client, first)["tags"] == ["scene.beach"]
    assert client.post(url, json={"tags": ["animal.dog"]}).is_success
    assert set(_indexed_photo(client, first)["tags"]) == {"animal.dog", "scene.beach"}
    assert set(_indexed_photo(client, second)["tags"]) == {"animal.dog", "animal.cat"}


@pytest.mark.integration
@pytest.mark.tc("LABEL-005")
@pytest.mark.parametrize("action", ["labels", "organize"])
def test_large_selection_with_stale_ids_does_not_overflow_bind_parameters(lib, action):
    """A selection may have more IDs than PostgreSQL accepts as separate bind arguments."""
    client, _, _ = lib
    aid, _ = _tagged_photo(client)
    ids = [aid, *(f"stale-{i}" for i in range(65_535))]
    sid = client.post("/api/v1/selections", json={"asset_ids": ids}).json()["id"]
    http = TestClient(client.app, raise_server_exceptions=False)
    url = f"/api/v1/selections/{sid}/{action}"
    if action == "labels":
        r = http.post(url, json={"tags": ["animal.cat"]})
        assert r.status_code == 404 and r.json()["code"] == "NOT_FOUND", r.text
        assert _indexed_photo(client, aid)["tags"] == ["scene.beach"]
    else:
        r = http.post(url, json={"target": {"root_alias": "sorted"}})
        assert r.status_code == 201, r.text
        plan = client.get(f"/api/v1/output-plans/{r.json()['plan_id']}").json()
        assert plan["status"] == "draft" and [a["asset_id"] for a in plan["actions"]] == [aid]


@pytest.mark.integration
@pytest.mark.tc("LABEL-006")
def test_selection_updates_the_search_index_past_an_existing_full_outbox_page(lib):
    from sqlalchemy import text

    client, _, _ = lib
    aid, url = _tagged_photo(client)
    peer = next(i["asset_id"] for i in client.post("/api/v1/search", json={}).json()["items"] if i["asset_id"] != aid)
    with client.app.state.opa.engine.begin() as c:
        c.execute(text("INSERT INTO index_outbox(asset_id) SELECT :id FROM generate_series(1,10000)"), {"id": peer})
    assert client.post(url, json={"tags": ["animal.cat"]}).is_success
    assert set(_indexed_photo(client, aid)["tags"]) == {"animal.cat", "scene.beach"}


@pytest.mark.integration
@pytest.mark.tc("LABEL-007")
def test_overlapping_batch_additions_keep_both_tags(lib):
    from concurrent.futures import ThreadPoolExecutor

    client, _, _ = lib
    aid, url = _tagged_photo(client)
    with ThreadPoolExecutor(max_workers=2) as pool:
        additions = [pool.submit(client.post, url, json={"tags": [tag]}) for tag in ("animal.cat", "animal.dog")]
        assert all(f.result(timeout=15).is_success for f in additions)
    assert set(_indexed_photo(client, aid)["tags"]) == {"animal.cat", "animal.dog", "scene.beach"}


def _owner_selection(client):
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]][:2]
    sid = client.post("/api/v1/selections", json={"asset_ids": ids}).json()["id"]
    return ids, f"/api/v1/selections/{sid}/organize"


def _owner_draft(client, url, alias="sorted"):
    return client.post(url, json={"target": {"root_alias": alias, "sub_path": "picked"}})


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-001")
@pytest.mark.parametrize("state", ["mixed", "missing", "read_only", "unknown"])
def test_owner_draft_needs_all_known_sources_and_one_writable_target(lib, state):
    from sqlalchemy import text

    client, _, _ = lib
    ids, url = _owner_selection(client)
    if state == "mixed":
        roots = [{"alias": "photos", "mode": "ro"}, {"alias": "sorted", "mode": "rw"}]
        assert client.post("/worker-api/v1/register", json={"worker_id": "other", "roots": roots}).is_success
    with client.app.state.opa.engine.begin() as c:
        if state == "mixed":
            c.execute(
                text(
                    "INSERT INTO source(id,workspace_id,worker_id,root_alias,include,exclude) "
                    "SELECT 'elsewhere',workspace_id,'other',root_alias,include,exclude FROM source LIMIT 1"
                )
            )
            c.execute(text("UPDATE asset_location SET source_id='elsewhere' WHERE asset_id=:id"), {"id": ids[1]})
        elif state == "missing":
            c.execute(text("UPDATE asset_location SET missing=true WHERE asset_id=:id"), {"id": ids[0]})
    r = _owner_draft(client, url, {"read_only": "photos", "unknown": "undeclared"}.get(state, "sorted"))
    assert r.status_code == 409, r.text
    assert r.json()["code"] == {"mixed": "MULTIPLE_WORKERS", "missing": "SELECTION_CHANGED"}.get(
        state, "TARGET_NOT_WRITABLE"
    )
    with client.app.state.opa.engine.begin() as c:
        assert c.scalar(text("SELECT count(*) FROM output_plan")) == 0


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-002")
@pytest.mark.parametrize("state", ["disappeared", "owner_lost", "root_read_only"])
def test_owner_approval_rechecks_before_dispatch(lib, state):
    from sqlalchemy import text

    client, w, tree = lib
    ids, url = _owner_selection(client)
    pid = _owner_draft(client, url).json()["plan_id"]
    with client.app.state.opa.engine.begin() as c:
        if state == "disappeared":
            c.execute(text("UPDATE asset_location SET missing=true WHERE asset_id=:id"), {"id": ids[0]})
        elif state == "owner_lost":
            c.execute(text("UPDATE job SET params=params-'worker_id' WHERE plan_id=:p"), {"p": pid})
        else:
            c.execute(
                text("""UPDATE worker SET roots='[{"alias":"photos","mode":"ro"},{"alias":"sorted","mode":"ro"}]'
                               WHERE id=:id"""),
                {"id": w.worker_id},
            )
    r = client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    assert r.status_code == 409, r.text
    with client.app.state.opa.engine.begin() as c:
        assert c.scalar(text("SELECT status FROM output_plan WHERE id=:p"), {"p": pid}) == "draft"
        assert c.scalar(text("SELECT count(*) FROM worker_task WHERE kind='apply'")) == 0
    assert not (tree.sorted / "picked").exists()


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-003")
def test_owner_estimate_cannot_redirect_copy_or_undo(lib):
    from sqlalchemy import text

    client, w, tree = lib
    _, url = _owner_selection(client)
    pid = _owner_draft(client, url).json()["plan_id"]
    with client.app.state.opa.engine.begin() as c:
        c.execute(
            text(
                "INSERT INTO worker_task(id, kind, payload, status, worker_id, job_id) "
                "SELECT 'unrelated','estimate','{}','done','other',id FROM job WHERE plan_id=:p"
            ),
            {"p": pid},
        )
    for action, kind in (("approve", "apply"), ("undo", "undo")):
        r = client.post(f"/api/v1/output-plans/{pid}/{action}", json={})
        assert r.is_success, r.text
        with client.app.state.opa.engine.begin() as c:
            assert c.scalar(text("SELECT worker_id FROM worker_task WHERE kind=:kind"), {"kind": kind}) == w.worker_id
        assert w.run_once()
        assert len(list((tree.sorted / "picked").glob("*.jpg"))) == (2 if kind == "apply" else 0)
        plan = client.get(f"/api/v1/output-plans/{pid}").json()
        assert plan["status"] == ("applied" if kind == "apply" else "undone")


def _lease_output(client, worker_id, boot_id, kind):
    return client.post("/worker-api/v1/lease", json={"worker_id": worker_id, "boot_id": boot_id, "only_kinds": [kind]})


def _leased_output(lib, kind):
    client, w, _ = lib
    _, url = _owner_selection(client)
    draft = _owner_draft(client, url).json()
    plan = f"/api/v1/output-plans/{draft['plan_id']}"
    assert client.post(f"{plan}/approve", json={}).is_success
    if kind == "undo":
        assert w.run_once()
        assert client.post(f"{plan}/undo").is_success
    task = _lease_output(client, w.worker_id, w.boot_id, kind).json()
    return plan, task


def _expire_output(client):
    from sqlalchemy import text

    with client.app.state.opa.engine.begin() as c:
        c.execute(text("UPDATE worker_task SET lease_expires_at=now()-interval '5 minutes' WHERE status='leased'"))
    assert client.post("/worker-api/v1/sweep").is_success


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-004")
@pytest.mark.parametrize("kind", ["apply", "undo"])
def test_output_expiry_does_not_transfer_to_another_machine(lib, kind):
    client, w, _ = lib
    _leased_output(lib, kind)
    _expire_output(client)
    assert client.post(
        "/worker-api/v1/register",
        json={
            "worker_id": "other",
            "boot_id": "second",
            "roots": [{"alias": "photos"}, {"alias": "sorted", "mode": "rw"}],
        },
    ).is_success
    assert _lease_output(client, "other", "second", kind).status_code == 204
    assert _lease_output(client, w.worker_id, "old-process", kind).status_code == 204
    assert _lease_output(client, w.worker_id, w.boot_id, kind).status_code == 200


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-005")
@pytest.mark.parametrize("kind", ["apply", "undo"])
def test_output_stale_progress_and_completion_cannot_replace_live_lease(lib, kind):
    client, w, _ = lib
    plan, old = _leased_output(lib, kind)
    _expire_output(client)
    fresh = _lease_output(client, w.worker_id, w.boot_id, kind).json()
    old_url = f"/worker-api/v1/tasks/{old['id']}"
    assert client.post(f"{old_url}/progress", json={}).json() == {"status": "ignored", "control": "cancel"}
    assert client.post(f"{old_url}/complete", json={"ok": False, "result": {}}).json()["status"] == "ignored"
    assert client.get(plan).json()["status"] == ("applying" if kind == "apply" else "undoing")
    w._run_task(fresh)
    assert client.get(plan).json()["status"] == ("applied" if kind == "apply" else "undone")


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-004")
@pytest.mark.parametrize("kind", ["apply", "undo"])
def test_output_replay_requires_journal_capability(lib, kind):
    client, w, _ = lib
    _leased_output(lib, kind)
    _expire_output(client)
    old = {
        "worker_id": w.worker_id,
        "boot_id": "legacy",
        "roots": [{"alias": "photos"}, {"alias": "sorted", "mode": "rw"}],
    }
    assert client.post("/worker-api/v1/register", json=old).is_success
    assert _lease_output(client, w.worker_id, "legacy", kind).status_code == 204
    w.register()
    assert _lease_output(client, w.worker_id, w.boot_id, kind).status_code == 200


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-006")
def test_output_never_leases_unowned_writes(lib):
    from sqlalchemy import text

    client, w, _ = lib
    with client.app.state.opa.engine.begin() as c:
        c.execute(text("INSERT INTO worker_task(id, kind, payload) VALUES ('a','apply','{}'), ('u','undo','{}')"))
    for kind in ("apply", "undo"):
        assert _lease_output(client, w.worker_id, w.boot_id, kind).status_code == 204


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-007")
def test_output_cancel_before_first_lease_never_writes(lib):
    client, w, tree = lib
    _, url = _owner_selection(client)
    draft = _owner_draft(client, url).json()
    plan = f"/api/v1/output-plans/{draft['plan_id']}"
    assert client.post(f"{plan}/approve", json={}).is_success
    result = client.post(f"/api/v1/jobs/{draft['job_id']}/cancel")
    assert result.is_success, result.text
    assert _lease_output(client, w.worker_id, w.boot_id, "apply").status_code == 204
    assert client.get(plan).json()["status"] == "cancelled"
    assert client.get(f"/api/v1/jobs/{draft['job_id']}").json()["status"] == "completed"
    assert not (tree.sorted / "picked").exists()


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-008")
def test_output_worker_stops_before_io_when_progress_is_ignored(lib):
    client, w, tree = lib
    plan, old = _leased_output(lib, "apply")
    _expire_output(client)
    w._run_task(old)
    assert not (tree.sorted / "picked").exists()
    assert client.get(plan).json()["status"] == "applying"


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-009")
@pytest.mark.parametrize("cancel", [False, True])
def test_replayed_copy_preserves_renamed_output_and_undo(lib, cancel):
    client, w, tree = lib
    plan, old = _leased_output(lib, "apply")
    payload = old["payload"]
    first = payload["actions"][0]
    existing = tree.sorted / first["dst_rel"]
    existing.parent.mkdir()
    existing.write_bytes(b"an unrelated file")
    # The journal committed the first rename before the Worker lost its response.
    initial = w._do_apply({**payload, "actions": [first]}, old["id"])["results"][0]
    assert initial["status"] == "done" and initial["dst_rel"] != first["dst_rel"]
    _expire_output(client)
    if cancel:
        jid = client.get(plan).json()["job_id"]
        assert client.post(f"/api/v1/jobs/{jid}/cancel").is_success
    assert w.run_once()
    finished = client.get(plan).json()
    assert finished["status"] == ("partially_applied" if cancel else "applied")
    assert finished["outcome"]["done"] == (1 if cancel else 2)
    assert finished["actions"][0]["dst_rel"] == initial["dst_rel"]
    assert len(list(existing.parent.glob("*.jpg"))) == (2 if cancel else 3)
    assert client.post(f"{plan}/undo").is_success
    assert w.run_once()
    assert list(existing.parent.glob("*.jpg")) == [existing]
    assert existing.read_bytes() == b"an unrelated file"


@pytest.mark.integration
@pytest.mark.tc("OUT-OWNER-010")
def test_replayed_copy_cannot_recover_an_unapproved_action(lib):
    client, w, tree = lib
    _, old = _leased_output(lib, "apply")
    payload = old["payload"]
    w.executor.journal.intent(payload["plan_id"], "outside-approval", "copy", {}, {})
    _expire_output(client)
    current = _lease_output(client, w.worker_id, w.boot_id, "apply").json()
    result = w._do_apply(current["payload"], current["id"])
    assert result["status"] == "failed"
    assert all(r["status"] == "failed" and r["error"] == "PLAN_STALE" for r in result["results"])
    assert not (tree.sorted / "picked").exists()


@pytest.mark.integration
@pytest.mark.tc("COL-033")
def test_col_033_a_selection_can_go_into_folders_by_month(lib):
    """A search result could only be copied into one folder, however many years it covered."""
    client, w, tree = lib
    sel = client.post("/api/v1/selections", json={"query": {}}).json()
    url, target = f"/api/v1/selections/{sel['id']}/organize", {"root_alias": "sorted", "sub_path": "trips"}
    r = client.post(url, json={"target": target, "layout": "date"})
    assert r.status_code == 201, r.text
    plan = client.get(f"/api/v1/output-plans/{r.json()['plan_id']}").json()
    assert plan["status"] == "draft" and len(plan["actions"]) == 6 and not (tree.sorted / "trips").exists()
    dates = {a["asset_id"]: a["taken_at"] for a in client.post("/api/v1/search", json={}).json()["items"]}
    for a in plan["actions"]:
        month = dates[a["asset_id"]][:7]
        assert a["dst_rel"].startswith(f"trips/{month[:4]}/{month}/")
    assert plan["summary"]["folders"] == len({d[:7] for d in dates.values()})
    assert client.post(f"/api/v1/output-plans/{plan['id']}/approve", json={}).status_code == 200
    while w.run_once():
        pass
    assert len([p for p in (tree.sorted / "trips").rglob("*") if p.is_file()]) == 6
    assert client.post(url, json={"target": target, "layout": "../x"}).status_code == 422


@pytest.mark.integration
@pytest.mark.tc("COL-034")
def test_col_034_a_selection_can_go_into_folders_by_content(lib):
    """What is settled goes to its category's folder; what nobody has settled to 「其他」, and the plan says how many."""
    client, w, tree = lib
    ids = [a["asset_id"] for a in client.post("/api/v1/search", json={}).json()["items"]]
    pets = client.post("/api/v1/selections", json={"asset_ids": ids[:2]}).json()["id"]
    assert client.post(f"/api/v1/selections/{pets}/labels", json={"category": "pets"}).status_code == 200
    sel = client.post("/api/v1/selections", json={"query": {}}).json()["id"]
    body = {"target": {"root_alias": "sorted", "sub_path": ""}, "layout": "content"}
    r = client.post(f"/api/v1/selections/{sel}/organize", json=body)
    assert r.status_code == 201, r.text
    plan = client.get(f"/api/v1/output-plans/{r.json()['plan_id']}").json()
    top = {a["asset_id"]: a["dst_rel"].split("/")[0] for a in plan["actions"]}
    assert {top[i] for i in ids[:2]} == {"動物"} and {top[i] for i in ids[2:]} == {"其他"}
    assert plan["summary"]["unsure"] == 4 and plan["status"] == "draft"
    assert not any(p.is_file() for p in tree.sorted.rglob("*"))  # nothing is written before the approval
    client.post(f"/api/v1/output-plans/{plan['id']}/approve", json={})
    while w.run_once():
        pass
    assert len([p for p in (tree.sorted / "動物").rglob("*") if p.is_file()]) == 2
