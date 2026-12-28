"""Cancelling a model download through the real worker loop and API (09b DL-037): the transfer ends within two seconds,
nothing of it stays on the disk, and its progress was seen to move. Random bytes; never real weights."""

import json
import shutil
import threading
import time

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_db.schema import engine_for
from opagent_registry.loader import BUILTIN_DIR
from opagent_testing.hfserver import HfFile, HfServer
from opagent_worker.agent import WorkerAgent
from sqlalchemy import text

UI = {"X-OPA-UI": "1"}
REV = "0123456789abcdef0123456789abcdef01234567"
FACE, PLAIN = "insightface-buffalo-l", "siglip2-so400m-384"


def until(what, seconds):
    end = time.monotonic() + seconds  # noqa: TID251 - a real process and a real socket
    while time.monotonic() < end:  # noqa: TID251
        if got := what():
            return got
        time.sleep(0.05)  # noqa: TID251
    raise AssertionError(f"not within {seconds} s")


@pytest.fixture
def x(embedded_pg, tmp_path):
    inner = HfFile("w600k_r50.onnx", 30_000_000, seed=1)
    from opagent_registry.loader import load_registry

    m = load_registry().models[PLAIN]
    v = m.spec.variants[0]
    repo = v.files[0].repo
    files = [HfFile(f.path, 30_000_000 if i == 0 else 1000, seed=i + 2) for i, f in enumerate(v.files)]
    srv = HfServer(repo, files, rate_bps=2_000_000).start()
    z = srv.release("deepinsight/insightface/releases/download/v0.7/buffalo_l.zip", inner)
    reg = tmp_path / "registry"
    shutil.copytree(BUILTIN_DIR, reg)
    pin = lambda f, **kw: {"path": f.path, "size": f.size, "sha256": f.sha256, **kw}
    pins = [
        {"model": FACE, "variant": "onnx-fp32", "revision": REV, "files": [pin(inner, archive_size=z.size)]},
        {"model": PLAIN, "variant": v.id, "revision": REV, "files": [pin(f, lfs_oid=f.sha256) for f in files]},
    ]
    (reg / "pins.lock").write_text(json.dumps({"schema_version": 1, "pins": pins}), encoding="utf-8")
    client = TestClient(create_app(dsn=embedded_pg.dsn, registry_dir=reg), base_url="http://127.0.0.1:8080")
    w = WorkerAgent(client, roots=[], home=tmp_path / "w", worker_id="w1", download_sources=[srv.url])
    w.archive_base, w.download_reserve_floor = srv.url, 0
    w.register()
    stop = threading.Event()
    loop = threading.Thread(target=w.run_forever, args=(stop,), daemon=True)
    loop.start()
    eng = engine_for(embedded_pg.dsn)

    def sql(q, **p):
        with eng.begin() as c:
            return c.execute(text(q), p).all()

    yield client, w, srv, sql, v.id
    stop.set()
    loop.join(20)
    w.close()
    eng.dispose()
    srv.stop()


@pytest.mark.integration
@pytest.mark.tc("DL-037")
@pytest.mark.parametrize("what", ["face switch", "face switch, by choosing the old one", "plain"])
def test_dl_037_cancel_stops_the_transfer_and_leaves_nothing(x, what):
    client, w, srv, sql, vid = x
    if what == "plain":
        r = client.post("/api/v1/workers/w1/installs", json={"variant": f"{PLAIN}@{vid}"}, headers=UI)
    else:
        client.post("/api/v1/faces/enable", json={"consent": True, "consent_text_version": "v1"}, headers=UI)
        r = client.put("/api/v1/faces/model", json={"model_id": FACE, "accept_license": True}, headers=UI)
    assert r.status_code == 202, r.text
    op = r.json()["operation_id"]
    read = lambda: sql("select status, progress from operation where id=:o", o=op)[0]
    until(lambda: (read().progress or {}).get("done", 0) > 1_000_000, 30)
    if what.endswith("old one"):
        client.put("/api/v1/faces/model", json={"model_id": "auraface-v1"}, headers=UI)
    else:
        assert client.post(f"/api/v1/operations/{op}/cancel", headers=UI).status_code == 200
    assert read().status in ("cancelling", "cancelled")
    big = max(srv.gets(), key=lambda g: g.get("sent", 0))
    until(lambda: "closed" in big, 2.0)
    assert big["sent"] < 25_000_000
    until(lambda: read().status == "cancelled", 5)
    until(lambda: not list(w.models_root.rglob("*.part")) and w._active_child is None, 5)
    assert sql("select count(*) from installation where kind='model'")[0][0] == 0
    s = client.get("/api/v1/faces/settings", headers=UI).json()["model"]
    assert s["switching"] is None and not any(c["installed"] for c in s["choices"])


@pytest.mark.integration
@pytest.mark.tc("DL-037")
@pytest.mark.parametrize("rate", [70_000, 2_000], ids=["slow", "stalled"])
def test_dl_037_with_a_slow_or_silent_server_too(x, rate):
    """回歸：慢速連線下進度一直是 0 B，按了取消還是一直傳到完。"""
    client, w, srv, sql, _vid = x
    srv.rate_bps = rate
    client.post("/api/v1/faces/enable", json={"consent": True, "consent_text_version": "v1"}, headers=UI)
    r = client.put("/api/v1/faces/model", json={"model_id": FACE, "accept_license": True}, headers=UI)
    op = r.json()["operation_id"]
    read = lambda: sql("select status, progress from operation where id=:o", o=op)[0]
    until(lambda: any(g.get("sent") for g in srv.gets()), 30)
    if rate > 10_000:
        until(lambda: (read().progress or {}).get("done", 0) > 0, 3)
        first = read().progress["done"]
        until(lambda: read().progress["done"] > first, 3)
        assert read().progress["done"] < 1_000_000
    client.post(f"/api/v1/operations/{op}/cancel", headers=UI)
    until(lambda: w._active_child is None, 2.5)  # two seconds, and the moment to notice here
    until(lambda: read().status == "cancelled", 2)
    assert not list((w.models_root / ".downloads").rglob("*.part*"))


@pytest.mark.integration
@pytest.mark.tc("DL-037")
def test_dl_037_paused_while_the_server_is_silent_goes_on_where_it_was(x):
    client, w, srv, sql, _vid = x
    srv.rate_bps = 2_000
    client.post("/api/v1/faces/enable", json={"consent": True, "consent_text_version": "v1"}, headers=UI)
    r = client.put("/api/v1/faces/model", json={"model_id": FACE, "accept_license": True}, headers=UI)
    op = r.json()["operation_id"]
    until(lambda: any(g.get("sent") for g in srv.gets()), 30)
    client.post(f"/api/v1/operations/{op}/pause", headers=UI)
    until(lambda: w._active_child is None, 2.5)
    (meta,) = (w.models_root / ".downloads").rglob("*.part.json")
    kept = json.loads(meta.read_text(encoding="utf-8"))["written"]
    assert kept > 0
    srv.rate_bps = 20_000_000
    client.post(f"/api/v1/operations/{op}/resume", headers=UI)
    until(lambda: sql("select status from operation where id=:o", o=op)[0][0] == "succeeded", 40)
    assert srv.gets()[-1]["range"] == f"bytes={kept}-"


@pytest.mark.integration
@pytest.mark.tc("DL-045")
@pytest.mark.parametrize("stopped", [True, False], ids=["already paused", "pausing"])
def test_dl_045_cancelling_a_paused_download_deletes_what_was_downloaded(x, stopped):
    """回歸：畫面說「已下載的會刪除」，先暫停再取消時卻留在磁碟上。另一個暫停中的下載不受影響。"""
    client, w, srv, sql, vid = x
    keep = w.models_root / ".downloads" / "another" / "f.part"
    keep.parent.mkdir(parents=True)
    keep.write_bytes(b"x")
    r = client.post("/api/v1/workers/w1/installs", json={"variant": f"{PLAIN}@{vid}"}, headers=UI)
    op = r.json()["operation_id"]
    read = lambda: sql("select status, progress from operation where id=:o", o=op)[0]
    until(lambda: (read().progress or {}).get("done", 0) > 500_000, 30)
    client.post(f"/api/v1/operations/{op}/pause", headers=UI)
    if stopped:
        until(lambda: w._active_child is None, 5)
        assert list((w.models_root / ".downloads" / op).rglob("*.part"))
    assert client.post(f"/api/v1/operations/{op}/cancel", headers=UI).json()["status"] == "cancelled"
    until(lambda: w._active_child is None and not (w.models_root / ".downloads" / op).exists(), 10)
    assert keep.exists()


@pytest.mark.integration
@pytest.mark.tc("DL-038")
def test_dl_038_cancelled_before_it_began_never_begins(embedded_pg):
    client = TestClient(create_app(dsn=embedded_pg.dsn), base_url="http://127.0.0.1:8080")
    client.post("/worker-api/v1/register", json={"worker_id": "w1", "roots": []}, headers=UI)
    eng = engine_for(embedded_pg.dsn)
    with eng.begin() as c:
        c.execute(text("insert into worker_task(id, kind, worker_id, payload) values ('d1', 'download', 'w1', '{}')"))
        c.execute(text("insert into operation(id, type, status, seq) values ('d1', 'model.download', 'queued', 1)"))
    assert client.post("/api/v1/operations/d1/cancel", headers=UI).json()["status"] == "cancelled"
    assert client.post("/worker-api/v1/lease", json={"worker_id": "w1", "wait_s": 0}, headers=UI).status_code == 204
    eng.dispose()
