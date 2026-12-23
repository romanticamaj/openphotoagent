"""Choosing another face model (07 §2.8, ADR-0085; 09b FACE-MDL, FACE-THR): consent, a switch in the background with
the old results answering, nothing a person decided lost, and never two models' vectors compared. The two models here
are fakes whose vectors have nothing in common, so any mix-up shows."""

from datetime import UTC, datetime

import pytest
import sqlalchemy
from opagent_api.faces import bio_session
from opagent_core import faces as F
from opagent_inference.fake_faces import FaceSpec, FakeFaceBackend
from opagent_registry.loader import load_registry
from opagent_testing.clock import FakeClock

from .test_faces_api import Faces, _library, _small

REG = load_registry()
AURA, BUFFALO = "auraface-v1", "insightface-buffalo-l"


class Other(FakeFaceBackend):
    """The same faces, another model: every vector turned to where the first model's never point."""

    fingerprint = REG.face_fingerprint(BUFFALO)

    def sample(self, person, i):
        v = super().sample(person, i)
        return v[7:] + v[:7]


class Stand(Faces):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.fb.fingerprint = REG.face_fingerprint(AURA)
        self.old, self.new = self.fb, Other()
        self.have(AURA)
        self.sql(
            "update worker set capabilities = capabilities || cast(:h as jsonb)",
            h='{"hw": {"os": "windows", "arch": "x86_64", "ram_gb": 32}, "disk_free": {"models": 50000000000}}',
        )

    def have(self, model):
        self.sql(
            "insert into installation(id, worker_id, kind, key, status) values (:i, 'w1', 'model', :k, 'installed')",
            i=model,
            k=f"{model}@onnx-fp32",
        )

    def put(self, status=202, **body):
        r = self.client.put("/api/v1/faces/model", json=body, headers=self.ui)
        assert r.status_code == status, r.text
        return r.json()

    def choose(self, model, **kw):
        self.put(model_id=model, **kw)
        return self.get("/faces/settings")

    def switching(self):
        s = self.get("/faces/settings")["model"]["switching"]
        return s and (s["phase"], s["done"], s["total"])

    def switch(self):
        self.have(BUFFALO)
        return self.choose(BUFFALO, accept_license=True)

    def ask(self, **q):
        q = {"limit": 5, "can": f"{AURA},{BUFFALO}", **q}
        r = self.client.get("/worker-api/v1/faces/missing", params=q, headers=self.ui)
        assert r.status_code == 200, r.text
        return r.json()

    def answer(self, page, backend=None, status=200, blank=()):
        fb = backend or (self.new if page["model"] == BUFFALO else self.old)
        items = []
        for it in page["items"]:
            found = fb.detect(it["rel"])
            for x in it["faces"]:
                near = min(found, key=lambda d: abs(d["bbox"][0] - x["bbox"][0]), default={"vec": None})
                items.append({"face_id": x["face_id"], "vec": None if it["rel"] in blank else near["vec"]})
        r = self.client.post(
            "/worker-api/v1/faces/vectors",
            json={"space_id": page["space_id"], "fingerprint": fb.fingerprint, "items": items},
            headers=self.ui,
        )
        assert r.status_code == status, r.text
        return r.json()

    def clock_on(self, days):
        self.client.app.state.opa.clock.advance(days * 86400)
        self.sql("update worker set last_heartbeat_at = :n", n=self.client.app.state.opa.clock.now())

    def fill(self, **kw):
        """What the worker's loop does until there is nothing left."""
        after, pages = "", 0
        while True:
            page = self.ask(after=after)
            if page["items"]:
                self.answer(page, **kw)
                after, pages = page["next"], pages + 1
            elif after:
                after = ""
            else:
                return pages

    def vectors(self):
        with bio_session(self.client.app.state.opa) as c:
            q = "select space_id, count(*) from bio.face_embedding group by 1"
            return dict(c.execute(sqlalchemy.text(q)).all())

    def op(self):
        return self.sql("select id, status, progress, waiting_reason from operation where type='face.reembed'").all()


@pytest.fixture
def f(embedded_pg, tmp_path):
    x = Stand(embedded_pg.dsn, tmp_path, clock=FakeClock(datetime(2026, 12, 22, tzinfo=UTC)))
    yield x
    x.eng.dispose()


def decisions(f):
    who = "select id, display_name, status, merged_into from person where display_name is not null order by 1"
    said = "select face_id, person_id, kind from face_assignment where superseded_at is null and actor='user:local' order by 1, 2, 3"
    state = "select id, person_id from face where state='confirmed' order by 1"
    return [f.sql(q).all() for q in (who, said, state)]


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-002")
def test_mdl_002_chosen_only_with_the_licence_accepted_and_the_file_there(f):
    f.enable()
    _library(f, people=(1,), per=3)
    m = f.get("/faces/settings")["model"]
    assert (m["id"], m["name"], m["switching"]) == (AURA, "AuraFace v1", None) and m["license"] == "Apache-2.0"
    size = {c["id"]: c["size_bytes"] for c in m["choices"]}
    assert size == {AURA: 260_694_151, BUFFALO: 288_621_354}  # what would be downloaded: the zip
    flags = {c["id"]: (c["installed"], c["accepted"]) for c in m["choices"]}
    assert flags == {AURA: (True, True), BUFFALO: (False, False)}
    out = f.put(409, model_id=BUFFALO)
    assert out["code"] == "FACE_MODEL_LICENSE_REQUIRED" and out["fixes"]
    assert f.sql("select count(*) from license_acceptance").scalar() == 0
    # nothing is downloaded before the licence is accepted, by any way in
    r = f.client.post("/api/v1/workers/w1/installs", json={"variant": f"{BUFFALO}@onnx-fp32"}, headers=f.ui)
    assert r.status_code == 409 and "LICENSE_CONSENT_REQUIRED" in {b["code"] for b in r.json()["blockers"]}
    assert f.sql("select count(*) from worker_task where kind='download'").scalar() == 0
    f.put(404, model_id="sface-2021dec")
    f.put(404, model_id="nope")
    r = f.client.put("/api/v1/faces/model", json={"model_id": AURA})
    assert r.status_code == 403  # the app only
    assert f.put(model_id=AURA) == {"operation_id": None} and f.op() == []  # already in use
    f.post("/faces/disable", {"delete": False})
    assert f.put(409, model_id=BUFFALO, accept_license=True)["code"] == "FACES_DISABLED"


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-009")
def test_mdl_009_one_yes_downloads_and_then_switches(f):
    f.enable()
    _library(f, people=(1, 2), per=4)
    f.sql("update worker set capabilities = jsonb_set(capabilities, '{disk_free,models}', '1000')")
    out = f.put(409, model_id=BUFFALO, accept_license=True)
    assert out["code"] == "DISK_INSUFFICIENT_MODELS" and out["fixes"]
    assert out["params"]["req"] >= 288_621_354 + 174_383_860  # the zip and what comes out of it
    assert f.sql("select model_id from license_acceptance").scalar() == BUFFALO  # said once, kept
    assert f.sql("select weights_license from face_consent where action='model_accept'").scalar()
    f.sql("update worker set capabilities = jsonb_set(capabilities, '{disk_free,models}', '50000000000')")
    op = f.put(model_id=BUFFALO)["operation_id"]
    assert f.put(model_id=BUFFALO)["operation_id"] == op  # asking again is the same one
    (task,) = f.sql("select id, payload from worker_task where kind='download'").all()
    assert task.id == op and task.payload["files"][0]["archive"] == {
        "asset": "deepinsight/insightface/releases/download/v0.7/buffalo_l.zip",
        "member": "w600k_r50.onnx",
        "size": 288_621_354,
    }
    sw = f.get("/faces/settings")["model"]["switching"]
    assert sw == {"operation_id": op, "phase": "downloading", "done": 0, "total": 288_621_354, "paused": False}
    assert f.ask()["items"] == []
    lease = f.client.post("/worker-api/v1/lease", json={"worker_id": "w1", "wait_s": 0}, headers=f.ui).json()
    assert lease["id"].partition("~")[0] == op
    report = {"progress": {"done": 1000, "total": 288_621_354, "unit": "bytes"}}
    f.client.post(f"/worker-api/v1/tasks/{lease['id']}/progress", json=report, headers=f.ui)
    assert f.switching() == ("downloading", 1000, 288_621_354)
    f.post(f"/operations/{op}/pause")
    assert f.get("/faces/settings")["model"]["switching"]["paused"] is True
    f.post(f"/operations/{op}/resume")

    def ended(tid, status):
        body = {"result": {"status": status, "installed": []}, "ok": True}
        f.client.post(f"/worker-api/v1/tasks/{tid}/complete", json=body, headers=f.ui)

    ended(lease["id"], "failed")
    assert f.switching() is None and f.get("/faces/settings")["model"]["id"] == AURA
    op = f.put(model_id=BUFFALO)["operation_id"]  # a download that failed does not stand in the way of another try
    lease = f.client.post("/worker-api/v1/lease", json={"worker_id": "w1", "wait_s": 0}, headers=f.ui).json()
    ended(lease["id"], "done")  # nobody is looking at the page
    assert f.switching() == ("reembedding", 0, 8)
    sw = f.get("/faces/settings")["model"]["switching"]
    assert sw["operation_id"] == f.op()[0].id != op and f.put(model_id=BUFFALO)["operation_id"] == sw["operation_id"]
    f.fill()
    assert f.get("/faces/settings")["model"]["id"] == BUFFALO
    # called off while downloading: the download ends and nothing is switched
    f.sql("delete from installation where key like 'auraface%'")
    f.clock_on(8)
    op = f.put(model_id=AURA)["operation_id"]
    assert f.switching()[0] == "downloading"
    assert f.put(model_id=BUFFALO) == {"operation_id": None} and f.switching() is None
    assert f.sql("select status from operation where id=:o", o=op).scalar() == "cancelled"


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-009")
def test_mdl_009_a_worker_is_needed_to_compute(f):
    f.enable()
    _library(f, people=(1,), per=3)
    f.have(BUFFALO)
    f.client.app.state.opa.clock.advance(3600)
    out = f.put(409, model_id=BUFFALO, accept_license=True)
    assert out["code"] == "WORKER_OFFLINE" and out["fixes"] and f.switching() is None


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-003")
def test_mdl_003_the_switch_runs_behind_the_old_results_and_keeps_every_decision(f):
    f.enable()
    ids = _library(f, people=(1, 2, 3), per=6)
    f.post("/faces/cluster")
    who = lambda i: f.sql("select person_id from face where id=:i", i=i).scalar()
    p1, p2 = who(ids[1][0]), who(ids[2][0])
    f.post(f"/people/{p1}/name", {"name": "小明"})
    f.post(f"/people/{p1}/review", {"yes": ids[1][:2], "no": ids[2][:1]})
    before, old = decisions(f), f.get("/faces/settings")["space_id"]
    s = f.switch()
    assert s["model"]["id"] == AURA and f.switching() == ("reembedding", 0, 18)
    told = f.client.get("/worker-api/v1/faces/model", headers=f.ui).json()
    assert told["model"] == AURA and told["next"] == {"model": BUFFALO, "fingerprint": Other.fingerprint}
    f.answer(f.ask())
    assert f.switching() == ("reembedding", 5, 18)
    (op,) = f.op()
    assert op.status == "running" and (op.progress["done"], op.progress["total"]) == (5, 18)
    # meanwhile: the old results answer, and a new photo is found at once and is in both in the end
    out = f.post("/faces/find", {"person_id": p1})
    assert {h["face_id"] for h in out["sure"]} == set(ids[1])
    fresh = f.photo("2026/n/IMG_p1.jpg")[1][0]
    assert who(fresh) == p1 and f.switching() == ("reembedding", 5, 19)
    f.fill()
    s = f.get("/faces/settings")
    assert (s["model"]["id"], s["model"]["switching"]) == (BUFFALO, None) and s["space_id"] != old
    assert [o.status for o in f.op()] == ["succeeded"]
    assert f.vectors() == {old: 19, s["space_id"]: 19}
    assert decisions(f) == before
    due = f.client.post("/worker-api/v1/faces/cluster-due", json={"min_new": 1}, headers=f.ui).json()
    assert due["ran"] is True  # what nobody decided is grouped again
    assert decisions(f) == before and who(ids[2][0]) != p1
    assert f.client.post("/worker-api/v1/faces/cluster-due", json={"min_new": 1}, headers=f.ui).json()["ran"] is False
    out = f.post("/faces/find", {"person_id": p1})
    assert {h["face_id"] for h in out["sure"]} == {*ids[1], fresh} and ids[2][0] not in str(out)
    f.fb = f.new
    later = f.photo("2026/m/IMG_p1.jpg")[1][0]
    assert who(later) == p1  # the new model takes over
    assert p2 in {p["id"] for p in f.get("/people")["people"]}


@pytest.mark.integration
@pytest.mark.tc("OP-026")
def test_op_026_asking_for_more_faces_does_not_undo_a_pause(f, monkeypatch):
    """回歸：Worker 要下一批臉時，先看有沒有暫停、再設為進行中；在這中間按暫停會被蓋掉（同 DL-039）。"""
    from opagent_api import face_model

    f.enable()
    _library(f, people=(1, 2), per=4)
    f.switch()
    op = f.op()[0].id
    session = face_model.fc.bio_session

    def pressed_now(st):
        monkeypatch.setattr(face_model.fc, "bio_session", session)
        f.post(f"/operations/{op}/pause")
        return session(st)

    monkeypatch.setattr(face_model.fc, "bio_session", pressed_now)
    f.ask()
    assert [o.status for o in f.op()] == ["paused"]
    assert f.ask()["items"] == []


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-004")
def test_mdl_004_paused_resumed_cancelled_and_offline(f):
    f.enable()
    _library(f, people=(1, 2), per=6)
    s = f.switch()
    f.answer(f.ask())
    op = f.op()[0].id
    f.post(f"/operations/{op}/pause")
    assert f.ask()["items"] == [] and f.op()[0].status == "paused"
    assert f.get("/faces/settings")["model"]["switching"]["paused"] is True
    f.post(f"/operations/{op}/resume")
    page = f.ask()
    assert len(page["items"]) == 5 and f.op()[0].status == "running"
    # a drive that is not there now is waited for: its faces are not given up
    assert f.ask(offline="photos")["items"] == [] and f.op()[0].waiting_reason == "SOURCE_OFFLINE"
    assert f.get("/faces/settings")["model"]["switching"] is not None
    assert f.ask(can=AURA)["items"] == [] and f.op()[0].waiting_reason == "MODEL_NOT_INSTALLED"
    assert f.ask()["items"] and f.op()[0].status == "running"
    f.post(f"/operations/{op}/cancel")
    m = f.get("/faces/settings")["model"]
    assert (m["id"], m["switching"], f.op()[0].status) == (AURA, None, "cancelled")
    f.answer(page, status=409)  # what was on its way is not taken any more
    assert f.ask()["items"] == []
    assert list(f.vectors()) == [s["space_id"]]  # the partly filled space is gone at once
    f.choose(BUFFALO)
    assert f.switching() == ("reembedding", 0, 12)
    f.answer(f.ask())
    assert f.put(model_id=AURA) == {"operation_id": None} and f.switching() is None  # the one in use: called off
    assert list(f.vectors()) == [s["space_id"]] and {o.status for o in f.op()} == {"cancelled"}
    assert s["space_id"] == f.get("/faces/settings")["space_id"]


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-005")
def test_mdl_005_back_within_seven_days_needs_no_computing_and_then_it_is_gone(f):
    f.enable()
    _library(f, people=(1, 2), per=4)
    old = f.get("/faces/settings")["space_id"]
    f.switch()
    f.fill()
    new = f.get("/faces/settings")["space_id"]
    prev = f.get("/faces/settings")["model"]["previous"]
    assert prev == {"id": AURA, "until": "2026-12-29T00:00:00+00:00"}
    s = f.choose(AURA)
    assert (s["space_id"], s["model"]["id"], s["model"]["switching"]) == (old, AURA, None) and f.fill() == 0
    assert s["model"]["previous"]["id"] == BUFFALO and f.choose(BUFFALO)["space_id"] == new
    assert {o.status for o in f.op()} == {"succeeded"}
    f.fb = f.new
    f.photo("2026/n/IMG_p2.jpg")
    f.choose(AURA)
    assert f.switching() == ("reembedding", 8, 9)  # only the photo since
    f.put(model_id=BUFFALO)  # called off: what was there before stays, to go back to
    assert f.vectors()[old] == 8 and f.get("/faces/settings")["model"]["previous"]["id"] == AURA
    f.choose(AURA)
    assert f.fill() == 1
    f.clock_on(8)
    assert f.get("/faces/settings")["model"]["previous"] is None
    f.client.post("/worker-api/v1/faces/cluster-due", json={"min_new": 1}, headers=f.ui)
    assert f.vectors() == {old: 9}


@pytest.mark.security
@pytest.mark.tc("FACE-GATE-008")
@pytest.mark.parametrize("how", ["disable", "purge", "purge and enable"])
@pytest.mark.parametrize("when", ["mid-switch", "after"])
def test_gate_008_off_and_purge_cover_both_models(f, how, when):
    f.enable()
    ids = _library(f, people=(1, 2), per=4)
    f.switch()
    page = f.ask()
    f.answer(page)
    rest = f.ask(after=page["next"])
    if when == "after":
        f.fill()
    name = f.get("/faces/settings")["workspace_name"]
    n = sum(f.vectors().values())
    f.post("/faces/disable", {"delete": how != "disable", "confirm": name})
    if how == "purge and enable":
        f.enable()
    assert f.ask()["items"] == [] and f.ask()["space_id"] is None
    f.answer(rest, status=409)  # already on its way when faces went off
    if how == "disable":
        assert sum(f.vectors().values()) == n
        f.enable()
        if when == "mid-switch":
            f.fill()  # goes on where it was
        assert f.get("/faces/settings")["model"]["id"] == BUFFALO
        assert len(f.post("/faces/find", {"face_ids": ids[1][:1]})["sure"]) >= 3
        return
    assert sum(f.vectors().values()) == 0 and f.sql("select count(*) from face").scalar() == 0
    assert f.sql("select count(*) from operation where type='face.reembed' and finished_at is null").scalar() == 0
    s = f.get("/faces/settings")
    assert s["model"]["switching"] is None and s["model"]["id"] == AURA


@pytest.mark.security
@pytest.mark.tc("FACE-MDL-006")
def test_mdl_006_vectors_of_one_model_never_land_in_the_other(f):
    """回歸: whatever model made it, a vector went into the space in use."""
    f.enable()
    ids = _library(f, people=(1, 2), per=4)
    f.switch()
    page = f.ask()
    f.answer(page, backend=f.fb, status=409)  # the old model's vectors for the new space
    f.fill()
    new = f.get("/faces/settings")["space_id"]
    aid, (late,) = f.photo("2026/late/IMG_p1.jpg")  # a worker that has not heard yet
    where = "select space_id from bio.face_embedding where face_id=:i"
    with bio_session(f.client.app.state.opa) as c:
        assert c.execute(sqlalchemy.text(where), {"i": late}).scalar() != new
    assert f.sql("select person_id from face where id=:i", i=late).scalar() is None
    assert f.fill() == 1  # and it is caught up with
    assert aid in {h["asset_id"] for h in f.post("/faces/find", {"face_ids": ids[1][:1]})["sure"]}
    st = f.client.app.state.opa
    st.face_queries["q"] = {"faces": [{"vec": f.fb.sample(1, "q")}], "expires": st.clock.now().replace(year=2030)}
    st.face_queries["q"]["space"] = new + 1  # a photo dropped before the switch
    assert f.post("/faces/find", {"query": "q"}, status=410)["code"] == "QUERY_EXPIRED"


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-007")
def test_mdl_007_nobody_keeps_the_box_and_the_decision_but_is_never_matched(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=4)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    f.post(f"/people/{p1}/name", {"name": "小明"})
    f.post(f"/faces/{ids[1][0]}/confirm", {"person_id": p1})
    blurred = f.sql("select l.rel_path from asset_location l join face x using (asset_id) where x.id=:i", i=ids[1][0])
    f.switch()
    f.fill(blank={blurred.scalar()})  # the new model says that one is nothing
    s = f.get("/faces/settings")
    assert s["model"]["switching"] is None and f.vectors()[s["space_id"]] == 7
    assert tuple(f.sql("select person_id, state from face where id=:i", i=ids[1][0]).one()) == (p1, "confirmed")
    out = f.post("/faces/find", {"person_id": p1})
    assert ids[1][0] in {h["face_id"] for h in out["sure"]}  # theirs, because someone said so
    assert f.fill() == 0  # not tried again and again
    assert ids[1][0] not in str(f.post("/faces/find", {"face_ids": ids[1][1:2]}))
    # a new photo of nothing: a box, no vector; the older model would still get to see it
    aid = f.add("2026/n/blur.jpg")
    body = {"bbox": [0.1, 0.1, 0.2, 0.2], "det_score": 0.9, "quality": {"min_side_px": 96}, "quality_tier": 2}
    r = f.client.post(
        "/worker-api/v1/faces",
        json={
            "worker_id": "w1",
            "asset_id": aid,
            "fingerprint": Other.fingerprint,
            "faces": [{**body, "nobody": True}],
        },
        headers=f.ui,
    )
    assert r.status_code == 200 and len(r.json()["face_ids"]) == 1 and f.vectors()[s["space_id"]] == 7
    assert f.fill() == 0
    f.choose(AURA)
    assert f.switching() == ("reembedding", 8, 9)


@pytest.mark.security
@pytest.mark.tc("FACE-MDL-008")
def test_mdl_008_deleted_biometrics_are_not_made_again(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=4)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    f.switch()
    page = f.ask(limit=50)
    f.post(f"/people/{p1}/ignore", {"delete_biometrics": True})
    f.answer(page)  # asked for before, answered after
    f.fill()
    assert set(f.vectors().values()) == {4}
    f.choose(AURA)
    f.fill()
    assert set(f.vectors().values()) == {4}


@pytest.mark.integration
@pytest.mark.tc("FACE-THR-001")
def test_thr_001_every_question_uses_the_thresholds_of_the_model_in_use(f):
    f.enable()
    ids = _library(f, people=(1, 2), per=6)
    f.post("/faces/cluster")
    p1 = f.sql("select person_id from face where id=:i", i=ids[1][0]).scalar()
    f.post(f"/people/{p1}/name", {"name": "A"})
    more = _small(f, 1, 3, "kid")
    space = f.get("/faces/settings")["space_id"]
    from opagent_api.face_model import thresholds

    st = f.client.app.state.opa
    assert thresholds(st, space) == F.THRESHOLDS
    # a model the catalogue does not know keeps the ones stored with its space
    high = {k: 0.95 for k in F.THRESHOLDS if not k.startswith("m")}
    f.sql(
        "update embedding_space set fingerprint='mine', model_key='mine',"
        " thresholds = thresholds || cast(:t as jsonb) where id=:s",
        t=__import__("json").dumps(high),
        s=space,
    )
    assert thresholds(st, space)["find_low"] == 0.95 and thresholds(st, space)["margin"] == F.THRESHOLDS["margin"]
    out = f.post("/faces/find", {"face_ids": ids[1][:1]})
    assert len(out["sure"]) == 1 and out["maybe"] == []
    assert [p["score"] for p in out["looks_like"]][1:] == []
    assert f.get(f"/people/{p1}/candidates")["items"] == []
    assert f.post("/people/from-find", {"name": "B", "face_ids": more, "reference_face_ids": more[:2]}, 409)[
        "code"
    ] == ("FACES_DIFFER")
    f.fb.fingerprint = "mine"
    late = f.photo("2026/n/IMG_p1.jpg", plan=[FaceSpec(person=1)])[1][0]
    assert f.sql("select state from face where id=:i", i=late).scalar() == "unassigned"
    f.sql("update face set person_id=null, state='unassigned'")
    f.sql("delete from face_assignment")
    assert f.post("/faces/cluster")["clusters"] == 0


@pytest.mark.security
@pytest.mark.tc("FACE-MDL-013")
@pytest.mark.parametrize("action", ["pause", "resume", "cancel"])
def test_mdl_013_stopping_a_switch_takes_what_starting_one_does(f, action):
    """回歸（安全審查）：換模型只能從畫面上按，但取消或暫停這個工作不必，會把算到一半的結果刪掉。"""
    f.enable()
    _library(f, people=(1, 2), per=6)
    f.switch()
    f.answer(f.ask())
    op = f.op()[0].id
    was = "paused" if action == "resume" else "running"
    if action == "resume":
        f.post(f"/operations/{op}/pause")
    no_ui = {k: v for k, v in f.ui.items() if k.lower() != "x-opa-ui"}
    r = f.client.post(f"/api/v1/operations/{op}/{action}", headers=no_ui)
    assert r.status_code == 403 and f.op()[0].status == was and f.switching() is not None


def choice(f, model=BUFFALO):
    return next(c for c in f.get("/faces/settings")["model"]["choices"] if c["id"] == model)


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-014")
def test_mdl_014_what_a_switch_takes_is_told_before_it_starts(f):
    """不變量 9：開始前給預估，而且是範圍。"""
    assert choice(f)["license_url"] == REG.models[BUFFALO].spec.license.url
    assert choice(f)["estimate"] is None  # faces are off: nothing to switch
    assert (choice(f)["model_name"], choice(f)["source"]) == (
        "InsightFace buffalo_l",
        "github.com/deepinsight/insightface",
    )
    assert (choice(f, AURA)["model_name"], choice(f, AURA)["source"]) == (
        "AuraFace v1",
        "huggingface.co/fal/AuraFace-v1",
    )
    f.enable()
    _library(f, people=(1, 2), per=5)
    f.photo("2025/both_p1_p2.jpg", plan=[FaceSpec("p1"), FaceSpec("p2")])
    f.clock_on(1)
    assert choice(f, AURA)["estimate"] is None  # in use
    e = choice(f)["estimate"]
    assert e["photos"] == 11 and 0 < e["low_s"] < e["high_s"]  # photos, not the 12 faces
    assert e["low_s"] <= 11 * 0.2 and e["high_s"] >= 11 * 0.5  # nothing measured here: wide
    # this computer's own rate, in faces: 12 of them at 0.1 a second
    f.sql("insert into perf_observation(op_type, items_per_s) values ('face.reembed', 0.1), ('scan', 500)")
    f.clock_on(1)
    e = choice(f)["estimate"]
    assert e["low_s"] < 120 < e["high_s"] and e["high_s"] < 120 * 3
    f.switch()
    f.fill()
    assert choice(f, BUFFALO)["estimate"] is None
    f.clock_on(1)
    assert choice(f, AURA)["estimate"] is None  # within seven days: nothing to compute, so nothing to say
    f.fb = f.new  # the worker knows by now which model is in use
    f.photo("2025/9/new_p1.jpg")
    f.client.app.state.opa.clock.advance(60)  # current within a minute
    e = choice(f, AURA)["estimate"]
    assert e["photos"] == 1 and e["low_s"] < e["high_s"]


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-014")
def test_mdl_014_polling_does_not_count_again(f):
    f.enable()
    _library(f, people=(1,), per=3)
    f.clock_on(1)
    seen = []
    sqlalchemy.event.listen(f.client.app.state.opa.engine, "before_cursor_execute", lambda *a: seen.append(a[2]))
    first = choice(f)["estimate"]
    counted = sum("count(DISTINCT f.asset_id)" in q for q in seen)
    assert counted == 1 and [choice(f)["estimate"] for _ in range(5)] == [first] * 5
    assert sum("count(DISTINCT f.asset_id)" in q for q in seen) == 1


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-015")
def test_mdl_015_the_measured_rate_counts_only_what_was_computed(f):
    """回歸：換回去時大部分早就算好，卻被當成這次算的，之後的預估會快上好幾倍。"""
    f.enable()
    _library(f, people=(1, 2), per=10)
    f.switch()
    f.fill()
    clock = f.client.app.state.opa.clock
    f.fb = f.new
    for i in range(6):
        f.photo(f"2025/9/new{i}_p1.jpg")
    f.sql("delete from perf_observation")
    f.choose(AURA)
    after, start = "", clock.monotonic()
    while True:
        clock.advance(10)  # one face in ten seconds
        page = f.ask(after=after, limit=1)
        if not page["items"]:
            if not after:
                break
            after = ""
            continue
        f.answer(page)
        after = page["next"]
    assert f.op()[-1].status == "succeeded"
    rate = f.sql("select items_per_s from perf_observation where op_type = 'face.reembed'").scalar()
    assert rate == pytest.approx(6 / (clock.monotonic() - start), rel=0.4)
