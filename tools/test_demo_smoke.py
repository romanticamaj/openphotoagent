"""The demo uses only a generated library, a one-off test database and a local read-only view."""

from __future__ import annotations

import hashlib
import socket
from urllib.parse import urlsplit

import httpx
import pytest
from fastapi import FastAPI

from tools import demo_smoke as demo


@pytest.mark.integration
@pytest.mark.tc("DEMO-005")
def test_photo_scan_without_model_and_no_real_settings(embedded_pg, tmp_path, monkeypatch):
    monkeypatch.setenv("OPAGENT_HOME", str(tmp_path / "untouched"))
    with demo.library(embedded_pg.dsn, tmp_path, videos=False) as session:
        assert session.report.get("photos") == 12
        assert session.report["months"] == {"2025-04": 4, "2025-08": 4, "2025-12": 4}
        assert session.report["thumbnails"] == 12
        assert session.report["videos"] == 0
        assert session.report["model"] is None
        assert session.report["unchanged"]
        assert not (tmp_path / "untouched").exists()


@pytest.mark.integration
@pytest.mark.tc("DEMO-009")
@pytest.mark.parametrize("showcase", [False, True])
def test_only_the_served_example_library_contains_lesson_labels(embedded_pg, tmp_path, showcase):
    from fastapi.testclient import TestClient

    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html></html>", encoding="utf-8")
    with (
        demo.library(embedded_pg.dsn, tmp_path, videos=False, dist=dist if showcase else None) as session,
        TestClient(session.app, base_url="http://127.0.0.1:8042") as browser,
    ):
        body = {"facets": ["category", "tags"], "collapse_duplicates": False, "limit": 12}
        data = demo.api(browser, "/search", "POST", body)
        if not showcase:
            assert not data["facets"].get("category")
            assert "example_categories" not in session.report
            return
        assert data["facets"].get("category") == {
            "transport": 3,
            "landscape": 3,
            "food": 2,
            "plants": 2,
            "pets": 1,
            "travel": 1,
        }
        assert session.report["example_categories"] == data["facets"]["category"]
        assert "category_top2" not in session.report
        filtered = demo.api(browser, "/search", "POST", {**body, "filters": {"category": "food"}})
        ids = [item["asset_id"] for item in filtered["items"]]
        assert len(ids) == 2
        names = {demo.api(browser, f"/assets/{aid}")["locations"][0]["rel_path"] for aid in ids}
        assert names == {"05-coffee.jpg", "11-noodles.jpg"}
        assert session.report["unchanged"] and not any((tmp_path / "sample" / "Sorted").iterdir())
        assert not demo.allowed(
            HOST,
            {
                "type": "http",
                "method": "PATCH",
                "path": f"/api/v1/assets/{ids[0]}/labels",
                "headers": [(b"host", HOST.encode()), (b"x-opa-ui", b"1")],
            },
        )


@pytest.mark.tc("DEMO-012")
def test_example_never_converts_an_uncertain_prediction_to_a_decision(monkeypatch):
    from types import SimpleNamespace

    from opagent_worker import quick_suggest

    async def score(model, vectors, tc):
        assert model == "pinned" and vectors == {"id": [1.0, 0.0]}
        assert tc["strategy"] == "cascade" and len(tc["classes"]) == 12
        return [
            {
                "asset_id": "id",
                "category": None,
                "uncertain": True,
                "candidates": ["travel", "food"],
                "score": 0.35,
                "margin": 0.01,
                "fingerprint": "quick-v1-test",
            }
        ]

    monkeypatch.setattr(quick_suggest, "score_vectors", score)
    monkeypatch.setattr(demo, "api", lambda client, path: {"content_hash": "hash"})
    worker = SimpleNamespace(embedder="pinned", _cascade=SimpleNamespace(image_cache={"hash": [1.0, 0.0]}))
    run = getattr(demo, "quick_report", None)
    assert callable(run), "the real classifier comparison must be independent of the prepared lesson"
    [row] = run(worker, {"id": "05-coffee.jpg"}, None)
    assert row["photo"] == "05-coffee.jpg" and row["category"] is None and row["uncertain"] is True
    assert row["candidates"] == ["travel", "food"] and "asset_id" not in row
    assert row["margin"] == 0.01 and row["score"] == 0.35


HOST = "127.0.0.1:36123"


@pytest.mark.tc("DEMO-007")
def test_photos_keep_the_actual_rank_and_even_a_missing_sailboat(monkeypatch):
    names = {"a": "02-orange-grove.jpg", "b": "07-window-cat.jpg", "c": "10-sailboat.jpg"}

    def search(client, path, method, body):
        assert path == "/search" and method == "POST"
        return {"items": [{"asset_id": i} for i in ("ab" if body["q"] == "貓" else "a")]}

    monkeypatch.setattr(demo, "api", search)
    result = demo.natural_search(None, names, videos=False)
    assert result["貓"]["photos"] == ["02-orange-grove.jpg", "07-window-cat.jpg"]
    assert result["貓"]["photo_rank"] == 2
    assert result["帆船"]["photo_rank"] is None
    assert result["帆船"]["photos"] == ["02-orange-grove.jpg"]


@pytest.mark.tc("DEMO-007")
def test_wrong_video_sample_is_a_smoke_failure(monkeypatch):
    def search(client, path, *args, **kwargs):
        if path == "/search":
            return {"items": []}
        return {
            "visual_status": "available",
            "current_embedded": 3,
            "items": [{"name": "Morning.mp4", "match": "visual", "matched_at_ms": 600}],
        }

    monkeypatch.setattr(demo, "api", search)
    with pytest.raises(AssertionError, match="貓"):
        demo.natural_search(None, {}, videos=True)


def _request(path="/api/v1/videos", method="GET", **headers):
    pairs = {"host": HOST, "x-opa-ui": "1", **headers}
    return {
        "type": "http",
        "method": method,
        "path": path,
        "headers": [(k.encode(), v.encode()) for k, v in pairs.items()],
    }


@pytest.mark.unit
@pytest.mark.tc("DEMO-006")
def test_demo_only_accepts_own_origin_and_safe_routes():
    assert demo.allowed(HOST, _request("/"))
    assert demo.allowed(HOST, _request("/api/v1/videos"))
    assert demo.allowed(HOST, _request("/api/v1/search", "POST", origin="http://" + HOST))
    assert not demo.allowed(HOST, _request(host="localhost:36123"))
    assert not demo.allowed(HOST, _request(origin="http://127.0.0.1:4321"))
    assert not demo.allowed(HOST, _request(**{"sec-fetch-site": "cross-site"}))
    assert not demo.allowed(HOST, _request("/api/v1/search", "POST", **{"x-opa-ui": ""}))
    assert not demo.allowed(HOST, _request("/api/v1/sources", "DELETE"))
    assert not demo.allowed(HOST, _request("/api/v1/output-plans/1/approve", "POST"))
    for path in (
        "/api/v1/mcp/clients",
        "/api/v1/models/discover",
        "/api/v1/roots",
        "/api/v1/sources/secret/browse",
        "/worker-api/v1/tasks",
        "/mcp/v1/rpc",
        "/api/v1/assets/a1/original",
        "/assets/../worker-api/v1/tasks",
    ):
        assert not demo.allowed(HOST, _request(path)), path


@pytest.mark.unit
@pytest.mark.tc("DEMO-006")
@pytest.mark.parametrize("path", ["capabilities", "reviews", "events", "memories/on-this-day", "approvals"])
def test_read_only_shell_dependencies_are_available(path):
    assert demo.allowed(HOST, _request(f"/api/v1/{path}"))
    assert not demo.allowed(HOST, _request(f"/api/v1/{path}", "POST"))


@pytest.mark.unit
@pytest.mark.tc("DEMO-006")
@pytest.mark.parametrize("path", ["roots", "ask/suggestions"])
def test_folder_alias_and_sample_prompts_are_for_the_same_origin_ui_only(path):
    url = f"/api/v1/{path}"
    same = {"sec-fetch-site": "same-origin"}
    assert demo.allowed(HOST, _request(url, **same))
    assert not demo.allowed(HOST, _request(url))
    assert not demo.allowed(HOST, _request(url, **same, **{"x-opa-ui": ""}))
    assert not demo.allowed(HOST, _request(url, "POST", **same))
    assert not demo.allowed(HOST, _request("/api/v1/ask", "POST", **same))


@pytest.mark.unit
@pytest.mark.tc("DEMO-007")
def test_only_manifest_pins_inside_the_explicit_model_directory(tmp_path):
    root = tmp_path / "models"
    root.mkdir()
    path = root / "vision.onnx"
    path.write_bytes(b"pinned")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    assert demo.weight_ok(root, path, 6, digest)
    assert not demo.weight_ok(root, path, 5, digest)
    outside = tmp_path / "vision.onnx"
    outside.write_bytes(path.read_bytes())
    assert not demo.weight_ok(root, outside, 6, digest)
    path.write_bytes(b"broken")
    assert not demo.weight_ok(root, path, 6, digest)
    assert not demo.weight_ok(root, root / "absent.onnx", 6, digest)
    demo.offline("socket.connect", (None, ("127.0.0.1", 1234)))
    with pytest.raises(PermissionError):
        demo.offline("socket.connect", (None, ("192.0.2.1", 443)))
    with pytest.raises(PermissionError):
        demo.offline("socket.bind", (None, ("0.0.0.0", 5050)))
    with pytest.raises(PermissionError):
        demo.offline("socket.getaddrinfo", ("example.test", 443))


@pytest.mark.integration
@pytest.mark.tc("STUDIO-DEMO-001")
def test_demo_html_marker_is_ephemeral_and_does_not_expand_the_boundary(tmp_path, monkeypatch):
    web = tmp_path / "web"
    web.mkdir()
    index = web / "index.html"
    original = '<!doctype html><html lang="zh-TW"><head></head><body>sample</body></html>'
    index.write_text(original, encoding="utf-8")
    monkeypatch.setattr(demo, "WEB", web)

    def ready(url, stop):
        with httpx.Client(base_url=url, trust_env=False) as client:
            for path in ("/", "/index.html", "/videos", "/explore", "/search?q=test"):
                r = client.get(path)
                assert r.status_code == 200, r.text
                assert 'data-opa-demo="readonly"' in r.text and 'lang="zh-TW"' in r.text
                assert "no-store" in r.headers["cache-control"]
                assert "connect-src 'self'" in r.headers["content-security-policy"]
            for path in ("ask", "selections", "faces/dismiss", "output-plans/p/approve"):
                assert client.post(f"/api/v1/{path}", headers={"X-OPA-UI": "1"}).status_code == 403
            assert client.get("/settings").status_code == 403
        stop.touch(exist_ok=False)

    demo.serve(FastAPI(), tmp_path, 12, ready)
    assert index.read_text(encoding="utf-8") == original


@pytest.mark.integration
@pytest.mark.tc("DEMO-008")
def test_local_view_can_stop_early_and_releases_its_port(tmp_path):
    app = FastAPI()
    served = []

    @app.get("/api/v1/videos")
    def videos():
        return {"total": 3}

    @app.post("/api/v1/sources")
    def mutate():
        pytest.fail("writes must not reach the app")

    @app.post("/api/v1/preflight")
    def preflight(body: dict):
        assert body == {"action": "search", "params": {}}
        return {"blockers": []}

    def ready(url, stop):
        assert urlsplit(url).hostname == "127.0.0.1"
        with httpx.Client(base_url=url, trust_env=False) as client:
            response = client.get("/api/v1/videos", headers={"X-OPA-UI": "1"})
            assert response.json() == {"total": 3}
            assert "connect-src 'self'" in response.headers["content-security-policy"]
            assert client.post("/api/v1/sources", headers={"X-OPA-UI": "1"}).status_code == 403
            assert client.get("/api/v1/videos", headers={"Origin": "https://example.test"}).status_code == 403
            headers = {"X-OPA-UI": "1"}
            path = "/api/v1/preflight"
            assert client.post(path, headers=headers, json={"action": "search", "params": {}}).status_code == 200
            assert client.post(path, headers=headers, json={"action": "organize.apply"}).status_code == 403
            assert (
                client.post(path, headers=headers, json={"action": "search", "params": {"root": "x"}}).status_code
                == 403
            )
        served.append(urlsplit(url).port)
        assert stop.parent == tmp_path
        stop.touch(exist_ok=False)

    demo.serve(app, tmp_path, 12, ready)
    assert len(served) == 1
    with socket.socket() as sock:
        sock.settimeout(1)
        assert sock.connect_ex(("127.0.0.1", served[0])) != 0
