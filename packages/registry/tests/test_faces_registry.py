"""Face models in the registry (07 §1.4, §8.1; FACE-GATE-005, FACE-PRV-004)."""

import pytest
import yaml
from opagent_registry.loader import BUILTIN_DIR, load_registry

FACE = ("face_detector", "face_embedder", "face_quality")


@pytest.mark.contract
@pytest.mark.tc("FACE-GATE-005")
def test_gate_005_bundled_face_weights_are_redistributable_and_local():
    reg = load_registry()
    faces = [m for m in reg.models.values() if m.spec.kind in FACE]
    assert {m.spec.id for m in faces} >= {"yunet-2023mar", "auraface-v1", "sface-2021dec", "insightface-buffalo-l"}
    for m in faces:
        assert all(v.runtime != "openai-compatible" for v in m.spec.variants), m.spec.id
        if m.spec.defaults.get("bundled"):
            assert m.spec.license.redistributable, m.spec.id
    ins = reg.models["insightface-buffalo-l"].spec
    assert not ins.license.redistributable and ins.license.requires_acceptance and not ins.defaults.get("bundled")
    # AuraFace is 249 MiB, over the installer budget: it comes with the person's opt-in (ADR-0026)
    assert {m.spec.id for m in faces if m.spec.defaults.get("bundled")} == {"yunet-2023mar"}


@pytest.mark.contract
@pytest.mark.tc("FACE-GATE-005")
def test_gate_005_remote_runtime_refused_for_face_models(tmp_path):
    spec = yaml.safe_load((BUILTIN_DIR / "models/auraface-v1.yaml").read_text(encoding="utf-8"))
    spec["id"] = "my-remote-face"
    spec["variants"][0]["runtime"] = "openai-compatible"
    for f in spec["variants"][0]["files"]:  # a well-formed user model, so the runtime rule is what refuses it
        f.update(size=1000, sha256="a" * 64)
    (tmp_path / "my-remote-face.yaml").write_text(yaml.safe_dump(spec), encoding="utf-8")
    reg = load_registry(user_dirs=[tmp_path])
    m = reg.models["my-remote-face"]
    assert m.status != "valid" and "FACE_REMOTE_RUNTIME" in str(m.errors)


@pytest.mark.contract
@pytest.mark.tc("FACE-PRV-004")
def test_prv_004_no_attribute_models_anywhere():
    text = "\n".join(p.read_text(encoding="utf-8") for p in (BUILTIN_DIR / "models").glob("*.yaml")).lower()
    for word in ("genderage", "gender", "emotion", "ethnicity", "age_estimation"):
        assert word not in text
    reg = load_registry()
    assert not [c for m in reg.models.values() for c in m.spec.capabilities if c in ("age", "gender", "emotion")]


ARCHIVE = {"github": "deepinsight/insightface", "tag": "v0.7", "asset": "buffalo_l.zip", "member": "w600k_r50.onnx"}


def _catalog(tmp_path, archive=None, pin=None):
    import json
    import shutil

    root = tmp_path / "builtin"
    shutil.copytree(BUILTIN_DIR, root)
    path = root / "models/insightface-buffalo-l.yaml"
    spec = yaml.safe_load(path.read_text(encoding="utf-8"))
    spec["variants"][0]["files"][0]["archive"] = archive or ARCHIVE
    path.write_text(yaml.safe_dump(spec), encoding="utf-8")
    files = [{"path": "w600k_r50.onnx", "size": 1000, "sha256": "a" * 64, **(pin or {})}]
    pins = [{"model": "insightface-buffalo-l", "variant": "onnx-fp32", "revision": "3" * 40, "files": files}]
    (root / "pins.lock").write_text(json.dumps({"schema_version": 1, "pins": pins}), encoding="utf-8")
    return root


@pytest.mark.contract
@pytest.mark.tc("REG-ARC-001")
def test_reg_arc_001_buffalo_l_is_one_member_of_the_official_release():
    m = load_registry().models["insightface-buffalo-l"]
    (f,) = m.spec.variant("onnx-fp32").files  # the recognition model only: our own detector stays
    assert f.role == "embedder" and f.archive.model_dump(exclude_none=True) == ARCHIVE
    assert f.archive.path == "deepinsight/insightface/releases/download/v0.7/buffalo_l.zip"
    assert m.spec.source.hf_repo is None and not m.spec.license.commercial_use


@pytest.mark.contract
@pytest.mark.tc("REG-ARC-001")
def test_reg_arc_001_an_archive_is_pinned_with_its_own_size(tmp_path):
    from opagent_registry.loader import RegistryLoadError

    m = load_registry(_catalog(tmp_path / "a", pin={"archive_size": 5000})).models["insightface-buffalo-l"]
    (f,) = m.pinned_files("onnx-fp32")
    assert (f.size, f.sha256, f.archive.size) == (1000, "a" * 64, 5000)
    assert m.pin_state == {"onnx-fp32": "pinned"} and m.fingerprint("onnx-fp32") == (
        "insightface-buffalo-l@onnx-fp32:" + "a" * 12
    )
    with pytest.raises(RegistryLoadError, match="archive_size"):
        load_registry(_catalog(tmp_path / "b"))
    with pytest.raises(RegistryLoadError, match=r"pins\.lock"):
        load_registry(_catalog(tmp_path / "c", archive={**ARCHIVE, "size": 5}, pin={"archive_size": 5000}))


@pytest.mark.contract
@pytest.mark.tc("REG-ARC-001")
@pytest.mark.parametrize(
    "bad",
    [
        {"github": "evil.example/x/y"},
        {"github": "../insightface"},
        {"tag": "v0.7/../.."},
        {"asset": "a/b.zip"},
        {"asset": "x.tar.gz"},
        {"member": "../w600k_r50.onnx"},
        {"member": "/abs.onnx"},
        {"member": "a\\b.onnx"},
        {"member": "weights.pkl"},
    ],
)
def test_reg_arc_001_an_archive_reference_cannot_point_elsewhere(bad):
    from opagent_registry.schema import ArchiveRef
    from pydantic import ValidationError

    ArchiveRef(**ARCHIVE)
    with pytest.raises(ValidationError):
        ArchiveRef(**{**ARCHIVE, **bad})


@pytest.mark.contract
@pytest.mark.tc("FACE-THR-001")
def test_thr_001_each_face_model_brings_its_thresholds():
    from opagent_core.faces import THRESHOLDS

    reg = load_registry()
    for mid in ("auraface-v1", "insightface-buffalo-l"):
        d = reg.models[mid].spec.defaults
        assert d["face_input"] == "arcface-112" and set(d["thresholds"]) == set(THRESHOLDS)
    aura, buffalo = reg.models["auraface-v1"].spec, reg.models["insightface-buffalo-l"].spec
    assert aura.defaults["thresholds"] == THRESHOLDS  # exactly as before
    assert "nobody_cut" not in aura.embedding and buffalo.embedding["nobody_cut"] == 0.25
    t = buffalo.defaults["thresholds"]  # measured: as many wrong matches as AuraFace has at its own values
    assert (t["find_low"], t["suggest"], t["looks_like"], t["find_high"], t["auto"]) == (0.45, 0.47, 0.53, 0.58, 0.62)
    assert reg.models["insightface-buffalo-l"].pin_state == {"onnx-fp32": "pinned"}
