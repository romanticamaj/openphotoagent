"""Another face model, through the real worker and API (09b FACE-MDL-010..012; ADR-0085)."""

import shutil
from types import SimpleNamespace

import pytest
from opagent_inference.fake_faces import FakeFaceBackend
from opagent_registry.loader import load_registry
from opagent_worker.agent import WorkerAgent

from .test_face_step import FX, UI, W

REG = load_registry()
AURA, BUFFALO = "auraface-v1", "insightface-buffalo-l"


class Other(FakeFaceBackend):
    fingerprint = REG.face_fingerprint(BUFFALO)

    def sample(self, person, i):
        v = super().sample(person, i)
        return v[7:] + v[:7]


@pytest.fixture
def w(embedded_pg, sandbox_tree, tmp_path):
    x = W(embedded_pg.dsn, sandbox_tree, tmp_path)
    x.tree, x.home = sandbox_tree, tmp_path / "w"
    x.fb.fingerprint = REG.face_fingerprint(AURA)
    x.new = Other()
    x.w.backend_factory = factory(x, AURA, BUFFALO)
    x.w.refresh_backends(notify=False)
    x.client.post("/api/v1/faces/enable", json={"consent": True, "consent_text_version": "v1"}, headers=UI)
    for m in (AURA, BUFFALO):
        x.sql(
            "insert into installation(id, worker_id, kind, key, status) values (:m, 'w1', 'model', :k, 'installed')",
            m=m,
            k=f"{m}@onnx-fp32",
        )
    yield x
    x.eng.dispose()


def factory(x, *have):
    models = {AURA: x.fb, BUFFALO: x.new}

    def build():
        got = {m: models[m] for m in have}
        return SimpleNamespace(vlm=x.w.backend, embedder=None, faces=got.get(AURA), face_models=got, problems=[])

    return build


def settings(x):
    return x.client.get("/api/v1/faces/settings", headers=UI).json()["model"]


def choose(x, model):
    r = x.client.put("/api/v1/faces/model", json={"model_id": model, "accept_license": True}, headers=UI)
    assert r.status_code == 202, r.text
    x.w.face_sync(force=True)


def idle(x, agent=None, turns=30):
    a = agent or x.w
    for _ in range(turns):
        a.face_sync(force=True)
        if not (a.faces_backlog_once() or a.faces_embed_again_once()):
            return
    raise AssertionError("never idle")


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-010")
def test_mdl_010_the_worker_embeds_again_in_the_background_across_a_restart(w, monkeypatch):
    idle(w)
    assert w.w.face_backend is w.fb and w.new.calls == 0  # both are on the disk: only the chosen one is used
    assert w.sql("select count(*) from face").scalar() == 4
    choose(w, BUFFALO)
    assert w.w.face_backend is w.fb  # until it is complete
    assert w.w.faces_embed_again_once(limit=1) == 1
    fresh = WorkerAgent(w.client, roots=w.tree.roots, home=w.home, backend=w.w.backend, worker_id="w1")
    fresh.backend_factory = w.w.backend_factory
    fresh.refresh_backends(notify=False)
    shutil.copy(FX / "IMG_0004.jpg", w.tree.photos / "IMG_p2_p3.jpg")  # added while it runs
    w.client.post(f"/api/v1/sources/{w.src}/scan")
    while fresh.run_once():
        pass
    scanned = w.new.calls
    idle(w, fresh)
    m = settings(w)
    assert (m["id"], m["switching"], m["previous"]["id"]) == (BUFFALO, None, AURA)
    assert fresh.face_backend is w.new and w.sql("select count(*) from face").scalar() == 6
    assert w.new.calls - scanned <= 4  # each photo once
    before = w.new.calls
    assert fresh.faces_backlog_once() == 0 and w.new.calls == before  # photos with nobody in them are not read again
    st = w.client.app.state.opa
    st.blobs["tok"] = (FX / "IMG_0001.jpg").read_bytes()
    out = w.w._do_face_embed_query({"blob": "tok", "name": "IMG_p3.jpg", "fingerprint": w.new.fingerprint}, "t1")
    assert out["faces"][0]["vec"] == w.new.sample(3, "IMG_p3.jpg#0")  # one still on the old model asks first


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-011")
def test_mdl_011_an_absent_drive_is_waited_for_and_a_lost_photo_is_not(w):
    idle(w)
    choose(w, BUFFALO)
    away = w.tree.photos.with_name("unplugged")
    w.tree.photos.rename(away)
    for _ in range(3):
        w.w.face_sync(force=True)
        w.w.faces_embed_again_once()
    m = settings(w)
    assert m["id"] == AURA and m["switching"]["done"] == 0
    assert w.sql("select waiting_reason from operation where type='face.reembed'").scalar() == "SOURCE_OFFLINE"
    away.rename(w.tree.photos)
    (w.tree.photos / "IMG_p2.jpg").unlink()  # the scan has not noticed yet
    w.w._again_wait = -1e9
    idle(w)
    m = settings(w)
    assert (m["id"], m["switching"]) == (BUFFALO, None)
    lost = "select count(*) from face where quality->'no_vec_in' is not null and quality->'no_vec_in' <> '[]'"
    assert w.sql(lost).scalar() == 1


@pytest.mark.integration
@pytest.mark.tc("FACE-MDL-012")
def test_mdl_012_a_model_that_is_not_there_is_not_replaced_by_another(w):
    idle(w)
    w.w.backend_factory = factory(w, AURA)
    w.w.face_models.clear()
    w.w.refresh_backends(notify=False)
    choose(w, BUFFALO)
    assert w.w.faces_embed_again_once() == 0
    assert w.sql("select waiting_reason from operation where type='face.reembed'").scalar() == "MODEL_NOT_INSTALLED"
    w.w.backend_factory = factory(w, AURA, BUFFALO)  # its download just ended
    w.w.refresh_backends(fill_missing=True, notify=False)
    assert w.w.face_backend is w.fb  # a download alone switches nothing
    idle(w)
    assert w.w.face_backend is w.new
    w.w.backend_factory = factory(w, AURA)
    w.w.face_models.clear()
    w.w.refresh_backends(notify=False)
    assert w.w.face_backend is None  # not the other one: its vectors mean something else
    w.client.post("/api/v1/faces/purge", json={"confirm": "Default"}, headers=UI)
    w.w.face_sync(force=True)
    assert w.w.face_backend is w.fb  # started over: the usual one
