"""Use the packaged CLI path with synthetic pinned snapshots and no model process."""

import hashlib
import uuid
from datetime import timedelta
from types import SimpleNamespace

import httpx
import pytest
from opagent_cli.main import cmd_worker
from opagent_registry.loader import load_registry
from opagent_worker import backends, downloads
from opagent_worker.agent import WorkerAgent

VLM = "qwen3-vl-8b-instruct"
Q4 = f"{VLM}@q4_k_m"
SMALL = "qwen3-vl-2b-instruct@q4_k_m"


def seed(root, reg, variant="q4_k_m", damaged=False, mid=VLM):
    m = reg.models[mid]
    for f in m.pinned_files(variant):
        content = (f.role or "fixture").encode()
        pin = m.pins[variant]["files"][f.path]
        m.pins[variant]["files"][f.path] = pin.model_copy(
            update={"size": len(content), "sha256": hashlib.sha256(content).hexdigest()}
        )
        path = backends.snapshot_path(root, f.repo, m.revision(variant), f.path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * len(content) if damaged and f.role == "weights" else content)


@pytest.fixture
def desktop(tmp_path, monkeypatch):
    root = tmp_path / "models"
    reg = load_registry()
    exe = tmp_path / backends.LLAMA
    exe.touch()
    monkeypatch.setenv("OPAGENT_LLAMA_SERVER", str(exe))
    monkeypatch.setenv("OPAGENT_LLAMA_CPU", "1")
    monkeypatch.setattr("opagent_worker.desktop_models.load_registry", lambda: reg)
    monkeypatch.setattr(WorkerAgent, "hw_summary", lambda self: {})
    monkeypatch.setattr(WorkerAgent, "doctor_report", lambda self: {})
    workers = []
    reports = []

    class Loopback:
        def post(self, path, json):
            if path.endswith("/register"):
                reports.append(json)
            if path.endswith("/complete"):
                assert path.endswith(f"/{reports[-1]['selection_request']}/complete")
                assert json["result"]["selection_boot"] == reports[-1]["boot_id"]
                return SimpleNamespace(status_code=200, json=lambda: {"status": "selected"})
            return SimpleNamespace(status_code=204, raise_for_status=lambda: None, json=lambda: {})

    monkeypatch.setattr(httpx, "Client", lambda *args, **kw: Loopback())
    original = WorkerAgent.run_once

    def capture(worker, *args, **kw):
        workers.append(worker)
        return original(worker, *args, **kw)

    monkeypatch.setattr(WorkerAgent, "run_once", capture)

    def boot():
        cmd_worker(
            SimpleNamespace(
                api="http://127.0.0.1",
                roots_file=str(tmp_path / "no-roots"),
                roots=None,
                home=str(tmp_path / "worker"),
                token_stdin=False,
                backend="auto",
                models_root=str(root),
                worker_id="desktop",
                once=True,
            )
        )
        return workers[-1]

    yield SimpleNamespace(root=root, registry=reg, boot=boot, reports=reports)
    for worker in workers:
        worker.close()


@pytest.mark.unit
@pytest.mark.tc("INF-LOCAL-010")
def test_desktop_auto_refuses_equal_size_corrupt_weights_before_building_adapter(desktop):
    seed(desktop.root, desktop.registry, damaged=True)
    w = desktop.boot()
    assert w.backend is None and not desktop.reports[-1]["models"]
    assert desktop.reports[-1].get("model_state", {}).get(Q4, {}).get("verification") == "corrupt"


@pytest.mark.unit
@pytest.mark.tc("INF-LOCAL-010")
def test_desktop_checks_every_file_once_then_rechecks_changes_and_reports_assignment(desktop, monkeypatch):
    seed(desktop.root, desktop.registry)
    original = downloads.verify_model_file
    checked = []

    def count(path, *args):
        checked.append(path)
        return original(path, *args)

    monkeypatch.setattr(downloads, "verify_model_file", count)
    w = desktop.boot()
    assert len(checked) == 2
    assert w.backend is not None
    state = desktop.reports[-1]["model_state"][Q4]
    assert state["verification"] == "verified" and state["device"] == "CPU"
    w.refresh_backends(fill_missing=True)
    assert len(checked) == 2
    weights = next(p for p in checked if "mmproj" not in p.name)
    weights.write_bytes(b"bad file")
    w.refresh_backends()
    assert w.backend is None
    assert desktop.reports[-1]["model_state"][Q4]["verification"] == "corrupt"


def payload(w, **updates):
    return {
        "worker_id": w.worker_id,
        "boot_id": w.boot_id,
        "variant": SMALL,
        "mode": "cpu",
        "expected": w.backend_factory.revision,
        "expires_at": (w.clock.now() + timedelta(seconds=90)).isoformat(),
        **updates,
    }


@pytest.mark.unit
@pytest.mark.tc("MDL-ASSIGN-001")
def test_startup_reports_checking_before_reading_weights_and_preserves_the_active_version(desktop, monkeypatch):
    seed(desktop.root, desktop.registry, mid=SMALL.split("@")[0])
    original = downloads.verify_model_file
    observed = []

    def verify(*args):
        observed.append(desktop.reports[-1].get("selection") if desktop.reports else None)
        return original(*args)

    monkeypatch.setattr(downloads, "verify_model_file", verify)
    w = desktop.boot()
    assert observed and all(item and item["checking"] for item in observed)
    old = w.backend
    seed(desktop.root, desktop.registry)
    w.refresh_backends(fill_missing=True)
    assert w.backend is old
    assert desktop.reports[-1]["model_state"][Q4]["verification"] == "verified"
    assert desktop.boot().backend.describe().model_fingerprint.startswith(SMALL + ":")
    seed(desktop.root, desktop.registry, mid=SMALL.split("@")[0], damaged=True)
    assert desktop.boot().backend is None
    assert desktop.reports[-1]["selection"]["issue"] == "MODEL_VERIFICATION_FAILED"


@pytest.mark.unit
@pytest.mark.tc("MDL-ASSIGN-002")
def test_explicit_cpu_switch_uses_no_gpu_or_weight_load_and_survives_restart(desktop):
    seed(desktop.root, desktop.registry)
    seed(desktop.root, desktop.registry, mid=SMALL.split("@")[0])
    w = desktop.boot()
    old = w.backend
    assert old.describe().model_fingerprint.startswith(Q4 + ":")
    task_id = str(uuid.uuid4())
    request = payload(w)
    result = w._do_select_vlm(request, task_id)
    assert result["status"] == "selected"
    assert w.backend is not old and w.backend.proc is None
    assert w.backend.describe().model_fingerprint.startswith(SMALL + ":")
    args = w.backend.args()
    assert args[args.index("-ngl") + 1] == "0"
    assert args[args.index("--device") + 1] == "none" and "--no-mmproj-offload" in args
    assert w.backend.parallel == 1 and not w.backend.has_gpu
    report = desktop.reports[-1]
    assert report["selection_request"] == task_id and report["selection"]["revision"] == task_id
    assert report["model_state"][SMALL]["mode"] == "cpu"
    assert report["model_state"][SMALL]["device"] == "CPU"
    assert w._do_select_vlm(request, str(uuid.uuid4()))["status"] == "failed"
    again = desktop.boot()
    assert again.backend.describe().model_fingerprint == w.backend.describe().model_fingerprint
    assert again.backend.n_gpu_layers == 0


@pytest.mark.unit
@pytest.mark.tc("MDL-ASSIGN-002")
def test_switching_device_only_preserves_the_cache_fingerprint(desktop, monkeypatch):
    seed(desktop.root, desktop.registry)
    monkeypatch.delenv("OPAGENT_LLAMA_CPU")
    monkeypatch.setattr(backends, "device_args", lambda *args: ["--device", "Vulkan1"])
    w = desktop.boot()
    first = w.backend
    assert first.extra_args == ["--device", "Vulkan1"]
    assert w._do_select_vlm(payload(w, variant=Q4), str(uuid.uuid4()))["status"] == "selected"
    assert w.backend is not first and w.backend.n_gpu_layers == 0
    assert w.backend.describe().model_fingerprint == first.describe().model_fingerprint
    assert w._do_select_vlm(payload(w, variant=Q4, mode="auto"), str(uuid.uuid4()))["status"] == "selected"
    assert w.backend.n_gpu_layers > 0 and w.backend.extra_args == ["--device", "Vulkan1"]


@pytest.mark.unit
@pytest.mark.tc("MDL-ASSIGN-003")
def test_selection_protects_old_adapter_on_busy_remote_stale_untrusted_or_failed_switch(desktop, monkeypatch):
    seed(desktop.root, desktop.registry)
    seed(desktop.root, desktop.registry, mid=SMALL.split("@")[0])
    w = desktop.boot()
    old = w.backend
    rev = w.backend_factory.revision

    def refused(**kw):
        assert w._do_select_vlm(payload(w, **kw), str(uuid.uuid4()))["status"] == "failed"
        assert w.backend is old and w.backend_factory.revision == rev

    for changes in (
        {"worker_id": "another"},
        {"boot_id": "previous"},
        {"expected": "stale"},
        {"expires_at": w.clock.now().isoformat()},
        {"variant": "../other"},
        {"mode": "cuda"},
        {"variant": "siglip2-so400m-384@onnx-fp16"},
        {"variant": VLM + "@q5_k_m"},
    ):
        refused(**changes)
    w.remote = True
    refused()
    w.remote = False
    w._dl_idle.clear()
    refused()
    w._dl_idle.set()
    with monkeypatch.context() as m:
        m.setattr(backends, "find_llama_server", lambda *a: None)
        refused()
    with monkeypatch.context() as m:
        m.setattr(w, "register", lambda **kw: (_ for _ in ()).throw(httpx.HTTPError("conflict")))
        refused()
    seed(desktop.root, desktop.registry, mid=SMALL.split("@")[0], damaged=True)
    refused()
    assert desktop.boot().backend.describe().model_fingerprint.startswith(Q4 + ":")
