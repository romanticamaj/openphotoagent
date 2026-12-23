"""GET /onboarding/recommendation: the one-sentence hardware conclusion and the single recommended combination
(04 §8.2 W3–W5, 06 §6.6, 08 §3.3). Backs journey A (E2E-A-001..005)."""

import json
import shutil
import threading
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from opagent_api import routes_models
from opagent_api.app import create_app
from opagent_db.schema import installation, operation, worker, worker_task
from opagent_registry.loader import BUILTIN_DIR
from opagent_testing.clock import AutoClock
from opagent_worker.agent import WorkerAgent
from sqlalchemy import insert, select, update

REV = "0123456789abcdef0123456789abcdef01234567"


def _pin(model, variant, files):
    """Catalog pins only: nothing is downloaded here, so sizes can be realistic."""
    return {
        "model": model,
        "variant": variant,
        "revision": REV,
        "files": [{"path": p, "size": n, "sha256": f"{i:064x}", "lfs_oid": f"{i:064x}"} for i, (p, n) in files],
    }


@pytest.fixture
def client(embedded_pg, sandbox_tree, tmp_path):
    reg = tmp_path / "registry"
    shutil.copytree(BUILTIN_DIR, reg)
    sig = enumerate(
        [
            ("onnx/vision_model_fp16.onnx", 300_000_000),
            ("onnx/text_model_fp16.onnx", 300_000_000),
            ("tokenizer.json", 1),
        ]
    )
    qw = enumerate([("Qwen3VL-8B-Instruct-Q4_K_M.gguf", 4_000_000_000), ("mmproj-Qwen3VL-8B-Instruct-F16.gguf", 1)], 5)
    sig = list(sig)
    pins = [
        _pin("siglip2-so400m-384", "onnx-fp16", sig),
        _pin("siglip2-so400m-384", "onnx-fp16-cpu", sig),
        _pin("qwen3-vl-8b-instruct", "q4_k_m", qw),
    ]
    (reg / "pins.lock").write_text(json.dumps({"schema_version": 1, "pins": pins}), encoding="utf-8")
    c = TestClient(create_app(dsn=embedded_pg.dsn, registry_dir=reg))

    def worker(hw: str, wid: str) -> str:
        WorkerAgent(c, roots=sandbox_tree.roots, home=tmp_path / wid, worker_id=wid, hw_profile=hw).register()
        return wid

    c.worker = worker  # type: ignore[attr-defined]
    return c


def _reco(client, hw):
    wid = client.worker(hw, hw)
    r = client.get("/api/v1/onboarding/recommendation", params={"worker_id": wid})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.integration
def test_standard_mode_one_combination_with_size_time_and_licence(client):
    r = _reco(client, "rtx5070ti-win11")
    assert r["mode"] == "standard"
    assert r["hardware"]["gpu"] and r["hardware"]["vram_gb"] == pytest.approx(16, abs=0.5)
    assert r["combo"]["variants"] == ["siglip2-so400m-384@onnx-fp16", "qwen3-vl-8b-instruct@q4_k_m"]  # embed first
    assert r["combo"]["download_bytes"] >= 4_600_000_000 and r["combo"]["download_minutes"] > 0
    assert r["licenses"] == ["Apache-2.0"] and r["requires_acceptance"] is False
    assert [w["code"] for w in r["warnings"]] == []


@pytest.mark.integration
def test_old_driver_offers_driver_page_and_vulkan(client):
    r = _reco(client, "nvidia-drv535")
    [w] = [w for w in r["warnings"] if w["code"] == "GPU_DRIVER_TOO_OLD"]
    types = {f["type"]: f for f in w["fixes"]}
    assert types["open_url"]["url"].startswith("https://") and types["choose_alternative"]["pack"] == "llamacpp-vulkan"
    assert "llamacpp-vulkan" in r["combo"]["packs"] and r["mode"] == "standard"


@pytest.mark.integration
def test_no_gpu_recommends_fast_mode_with_explicit_time(client):
    r = _reco(client, "no-gpu-linux")
    assert r["mode"] == "fast"
    assert r["combo"]["variants"] == ["siglip2-so400m-384@onnx-fp16-cpu"]
    assert "GPU_NOT_FOUND" in [w["code"] for w in r["warnings"]]
    lo, hi = r["per_1000_minutes"]
    assert 0 < lo <= hi  # from the measured CPU prior (0.4–0.8 photos/s, ADR-0026) → about 21–42 minutes per 1,000
    assert lo == pytest.approx(1000 / 0.8 / 60, rel=0.01) and hi == pytest.approx(1000 / 0.4 / 60, rel=0.01)


HW = "rtx5070ti-win11"
SIG = "siglip2-so400m-384@onnx-fp16"
VLM = "qwen3-vl-8b-instruct@q4_k_m"


def _combo(client):
    r = client.get("/api/v1/onboarding/recommendation", params={"worker_id": HW})
    assert r.status_code == 200
    return r.json()["combo"]


def _onboard(client, *keys):
    r = client.post("/api/v1/onboarding/install", json={"worker_id": HW, "variants": list(keys)})
    assert r.status_code == 202, r.text
    return r.json()


def _installed(c, key, status="installed"):
    c.execute(
        insert(installation).values(id=key, worker_id=HW, kind="model", key=key, status=status, size_bytes=1, files=[])
    )


def _caps(c, **changes):
    caps = c.execute(select(worker.c.capabilities).where(worker.c.id == HW)).scalar_one()
    c.execute(update(worker).where(worker.c.id == HW).values(capabilities={**caps, **changes}))


@pytest.mark.integration
@pytest.mark.tc("MDL-PLAN-001")
def test_install_quote_counts_only_the_model_files_it_can_actually_queue(client):
    combo = _reco(client, HW)["combo"]
    assert combo["packs"] == ["llamacpp-cuda13"] and combo["runtime"] == "vulkan"
    assert combo["download_bytes"] == 4_600_000_002
    assert combo["download_minutes"] == 3.8 and not combo["estimated"]
    assert combo["installed"] == combo["in_progress"] == combo["blocked"] == []
    with client.app.state.opa.engine.begin() as c:
        _installed(c, SIG)
    partial = _combo(client)
    assert partial["installed"] == [SIG] and partial["download_bytes"] == 4_000_000_001
    assert partial["download_minutes"] == 3.3
    plan = _onboard(client, VLM, SIG, VLM)
    assert plan["order"] == [SIG, VLM] and plan["installed"] == [SIG] and len(plan["operations"]) == 1
    with client.app.state.opa.engine.begin() as c:
        [payload] = c.execute(select(worker_task.c.payload).where(worker_task.c.kind == "download")).scalars()
        assert payload["variant"] == VLM and sum(f["size"] for f in payload["files"]) == partial["download_bytes"]


@pytest.mark.integration
@pytest.mark.tc("MDL-PLAN-002")
def test_repeated_setup_reuses_pending_downloads_and_skips_installed_files(client):
    _reco(client, HW)
    with client.app.state.opa.engine.begin() as c:
        _installed(c, VLM)
    first = _onboard(client, SIG, VLM)
    again = _onboard(client, SIG, VLM)
    assert len(first["operations"]) == 1 and first["operations"] == again["operations"]
    assert again["in_progress"] == [SIG] and again["installed"] == [VLM]
    quote = _combo(client)
    assert quote["in_progress"] == [SIG] and quote["installed"] == [VLM]
    assert quote["download_bytes"] == 0 and not quote["blocked"]
    with client.app.state.opa.engine.begin() as c:
        tasks = c.execute(select(worker_task.c.id).where(worker_task.c.kind == "download")).scalars().all()
        assert tasks == first["operations"]


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MDL-PLAN-003")
def test_setup_rechecks_real_download_preflight_including_combined_disk_budget(client):
    _reco(client, HW)
    with client.app.state.opa.engine.begin() as c:
        _caps(c, disk_free={"models": 4_300_000_000})
    quote = _combo(client)
    denied = [{"variant": VLM, "code": "DISK_INSUFFICIENT_MODELS"}]
    assert quote.get("blocked") == denied and quote["download_bytes"] == 600_000_001
    with client.app.state.opa.engine.begin() as c:
        _caps(c, disk_free={"models": 1})
    plan = _onboard(client, VLM, SIG)
    assert plan["blocked"] == [{"variant": SIG, "code": "DISK_INSUFFICIENT_MODELS"}, *denied]
    assert plan["operations"] == []


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MDL-PLAN-003")
def test_pending_download_reserves_the_shared_disk_budget(client):
    _reco(client, HW)
    with client.app.state.opa.engine.begin() as c:
        _caps(c, disk_free={"models": 4_300_000_000})
    first = _onboard(client, SIG)
    assert len(first["operations"]) == 1
    denied = [{"variant": VLM, "code": "DISK_INSUFFICIENT_MODELS"}]
    pf = client.post(
        "/api/v1/preflight", json={"action": "model.download", "params": {"worker_id": HW, "variant": VLM}}
    )
    assert pf.status_code == 200 and [b["code"] for b in pf.json()["blockers"]] == ["DISK_INSUFFICIENT_MODELS"]
    direct = client.post(f"/api/v1/workers/{HW}/installs", json={"variant": VLM})
    assert direct.status_code == 409 and direct.json()["blockers"][0]["code"] == "DISK_INSUFFICIENT_MODELS"
    assert _combo(client)["blocked"] == denied
    assert _onboard(client, VLM)["blocked"] == denied
    with client.app.state.opa.engine.begin() as c:
        assert (
            c.execute(select(worker_task.c.id).where(worker_task.c.kind == "download")).scalars().all()
            == first["operations"]
        )
        c.execute(
            update(operation)
            .where(operation.c.id == first["operations"][0])
            .values(status="running", progress={"done": 550_000_000, "total": 600_000_001, "unit": "bytes"})
        )
    assert _combo(client)["blocked"] == []


@pytest.mark.integration
@pytest.mark.tc("MDL-PLAN-002")
def test_download_on_another_worker_does_not_use_local_budget_or_report_pending(client):
    _reco(client, HW)
    other = client.worker(HW, "other-worker")
    response = client.post("/api/v1/onboarding/install", json={"worker_id": other, "variants": [VLM, SIG]})
    assert response.status_code == 202 and len(response.json()["operations"]) == 2
    with client.app.state.opa.engine.begin() as c:
        _caps(c, disk_free={"models": 5_000_000_000})
    quote = _combo(client)
    assert not quote["in_progress"] and not quote["blocked"] and quote["download_bytes"] == 4_600_000_002


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MDL-PLAN-003")
def test_setup_prohibits_custom_code_and_unknown_compatibility_even_when_pinned(client, monkeypatch):
    _reco(client, HW)
    original = routes_models._variant_view

    def unverified(model, vid, ctx):
        row = original(model, vid, ctx)
        if row["key"] == VLM:
            row["trust_remote_code"] = True
        if row["key"] == SIG:
            row["compat"] = {"level": "unknown", "reasons": []}
        return row

    monkeypatch.setattr(routes_models, "_variant_view", unverified)
    quote = _combo(client)
    assert quote["download_bytes"] == 0 and len(quote.get("blocked", [])) == 2
    plan = _onboard(client, SIG, VLM)
    assert not plan["operations"] and plan["blocked"] == quote["blocked"]
    assert plan["blocked"][0] == {"variant": SIG, "code": "MODEL_CAPABILITY_MISMATCH"}
    assert plan["blocked"][1] == {"variant": VLM, "code": "MODEL_REMOTE_CODE_UNCONFIRMED"}
    for key in (SIG, VLM):
        denied = client.post(f"/api/v1/workers/{HW}/installs", json={"variant": key})
        assert denied.status_code == 409 and denied.json()["code"] == "PREFLIGHT_BLOCKED"
    with client.app.state.opa.engine.begin() as c:
        assert not c.execute(select(worker_task.c.id).where(worker_task.c.kind == "download")).first()


@pytest.mark.integration
@pytest.mark.tc("MDL-PLAN-003")
def test_unknown_compatibility_can_still_be_inspected(client, monkeypatch):
    _reco(client, HW)
    original = routes_models._variant_view

    def unknown(model, vid, ctx):
        row = original(model, vid, ctx)
        if row["key"] == SIG:
            row["compat"] = {"level": "unknown", "reasons": []}
        return row

    monkeypatch.setattr(routes_models, "_variant_view", unknown)
    reply = client.get("/api/v1/models/siglip2-so400m-384", params={"worker_id": HW})
    assert reply.status_code == 200
    assert reply.json()["best_variant"] != "onnx-fp16"


@pytest.mark.integration
@pytest.mark.tc("MDL-PLAN-004")
def test_classification_prefers_worker_fingerprint_then_largest_healthy_local_variant(client):
    _reco(client, HW)
    st = client.app.state.opa
    small = "qwen3-vl-2b-instruct@q4_k_m"
    with st.engine.begin() as c:
        _installed(c, small)
        _installed(c, VLM)
        _installed(c, "qwen3-vl-8b-instruct@q8_0", status="corrupt")
        assert routes_models.job_vlm_key(c, st, HW) == VLM
        _caps(c, models={"caption": small + ":abc123"})
        assert routes_models.job_vlm_key(c, st, HW) == small


@pytest.mark.integration
@pytest.mark.tc("DL-025")
@pytest.mark.parametrize(
    ("raw", "expected"),
    [(1_000_000_000, 0), (2 * 1024**3 + 4_300_000_000, 4_300_000_000), (500_000_000_000, 490_000_000_000)],
)
def test_worker_registers_the_same_spendable_model_disk_as_the_downloader(
    client, tmp_path, sandbox_tree, raw, expected, monkeypatch
):
    monkeypatch.setattr(shutil, "disk_usage", lambda path: SimpleNamespace(free=12345))
    w = WorkerAgent(client, roots=sandbox_tree.roots, home=tmp_path / HW, worker_id=HW, hw_profile=HW)
    w.doctor_env["disk"] = {"models_free": raw}
    w.register()
    with client.app.state.opa.engine.begin() as c:
        assert c.execute(select(worker.c.disk_free).where(worker.c.id == HW)).scalar_one() == {
            "models": expected,
            "output:sorted": 12345,
        }
    combo = _combo(client)
    assert combo["download_bytes"] == (
        0 if expected == 0 else 600_000_001 if expected < 5_000_000_000 else 4_600_000_002
    )


@pytest.mark.integration
@pytest.mark.tc("DL-026")
def test_desktop_worker_updates_disk_budget_and_invalidates_previous_preflight(
    client, tmp_path, sandbox_tree, monkeypatch
):
    monkeypatch.setattr(shutil, "disk_usage", lambda path: SimpleNamespace(free=12345))
    clock = AutoClock()
    stop = threading.Event()
    reports = []

    class Channel:
        def post(self, path, *, json):
            if path.endswith("/lease"):
                clock.advance(5)
                if clock.monotonic() >= 15:
                    stop.set()
                return SimpleNamespace(status_code=204)
            if path.endswith("/heartbeat"):
                reports.append(json["disk_free"])
            return client.post(path, json=json)

    w = WorkerAgent(Channel(), roots=sandbox_tree.roots, home=tmp_path / HW, worker_id=HW, hw_profile=HW, clock=clock)
    w.doctor_env["disk"] = {"models_free": 10_000_000_000}
    w.register()
    request = {"action": "model.download", "params": {"worker_id": HW, "variant": SIG}}
    before = client.post("/api/v1/preflight", json=request).json()
    assert before["ready"]
    w.doctor_env["disk"] = {"models_free": 2 * 1024**3 + 500_000_000}
    w._quick_loop(stop)
    assert reports == [{"models": 500_000_000, "output:sorted": 12345}] * 2
    assert _combo(client)["download_bytes"] == 0
    after = client.post("/api/v1/preflight", json={**request, "fingerprint": before["fingerprint"]}).json()
    assert not after["ready"] and after["blockers"][0]["code"] == "DISK_INSUFFICIENT_MODELS"
    assert not _onboard(client, SIG)["operations"]


@pytest.mark.integration
@pytest.mark.tc("INF-LOCAL-011")
def test_desktop_registration_reports_actual_assignment_and_detects_corrupted_installation(client):
    _reco(client, HW)
    with client.app.state.opa.engine.begin() as c:
        _installed(c, VLM)
        _installed(c, SIG)
        caps = c.execute(select(worker.c.capabilities).where(worker.c.id == HW)).scalar_one()
    response = client.post(
        "/worker-api/v1/register",
        json={
            "worker_id": HW,
            "roots": [],
            "hw": caps["hw"],
            "models": {"caption": VLM + ":verified", "tag": VLM + ":verified", "classify": "cascade-test"},
            "model_state": {
                VLM: {"verification": "verified", "device": "CPU", "mode": "cpu"},
                SIG: {"verification": "corrupt"},
            },
        },
    )
    assert response.status_code == 200
    rows = client.get("/api/v1/models", params={"worker_id": HW}).json()["items"]
    variants = {variant["key"]: variant for row in rows for variant in row["variants"]}
    assert variants[VLM].get("assignment") == {"tasks": ["caption", "tag", "classify"], "device": "CPU", "mode": "cpu"}
    assert variants[VLM]["verification"] == "verified"
    assert variants[SIG]["verification"] == "corrupt" and variants[SIG]["installation"]["status"] == "corrupt"
    assert variants[SIG]["assignment"] is None
    quote = _combo(client)
    assert quote["installed"] == [VLM] and quote["download_bytes"] == 600_000_001
    assert len(_onboard(client, SIG)["operations"]) == 1
