"""Run modes without a launch token (`opagent api`, `opagent dev`, Docker all-in-one): ADR-0082.

No credential exists there, but the browser-side attacks still have to fail: a DNS-rebinding page (its Host names the
attacker), a cross-site page posting a decision, and a LAN bind that forgot to ask for the password."""

import pytest
from fastapi.testclient import TestClient
from opagent_api.app import create_app
from opagent_api.security import hash_password
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M

UI = {"X-OPA-UI": "1"}
TOKEN = "t" * 64


def _local(embedded_pg, hosts=(), base="http://127.0.0.1:47800"):
    return TestClient(create_app(dsn=embedded_pg.dsn, clock=FakeClock(), allowed_hosts=hosts), base_url=base)


@pytest.mark.integration
@pytest.mark.tc("DESK-064")
def test_desk_064_no_token_mode_still_checks_host_and_origin(embedded_pg):
    c = _local(embedded_pg)
    assert c.get("/api/v1/sources").status_code == 200  # no credential in this mode
    # DNS rebinding: the attacker's name resolves to 127.0.0.1, so the page is same-origin, but Host still names it
    for host in ("evil.example", "evil.example:47800", "127.0.0.1.evil.example:47800"):
        r = c.get("/api/v1/sources", headers={"Host": host})
        assert r.status_code == 403 and r.json()["code"] == "HOST_NOT_ALLOWED", host
    assert c.get("/healthz", headers={"Host": "evil.example"}).status_code == 403  # every path, not only the API
    assert c.post("/mcp/v1/rpc", json={}, headers={"Host": "evil.example"}).status_code == 403
    r = c.get("/api/v1/sources", headers={"Origin": "http://evil.example"})
    assert r.status_code == 403 and r.json()["code"] == "HOST_NOT_ALLOWED"
    # the browser on the same machine, the Vite dev server in front (another port), the e2e stack (any port)
    for host in ("127.0.0.1:47800", "localhost:47800", "localhost:5173", "[::1]:47800", "127.0.0.1:51234"):
        assert c.get("/api/v1/sources", headers={"Host": host}).status_code == 200, host
    for origin in ("http://127.0.0.1:47800", "http://localhost:5173"):
        assert c.get("/api/v1/sources", headers={"Origin": origin}).status_code == 200, origin


@pytest.mark.integration
@pytest.mark.tc("DESK-064")
def test_desk_064_an_embedded_app_is_not_checked_unless_asked(embedded_pg):
    """`create_app` without `allowed_hosts` (tests, tools embedding the app) keeps answering any Host."""
    c = TestClient(create_app(dsn=embedded_pg.dsn, clock=FakeClock()))
    assert c.get("/api/v1/sources").status_code == 200  # Host: testserver


@pytest.mark.integration
@pytest.mark.tc("DESK-065")
def test_desk_065_allowed_hosts_names_a_reverse_proxy(embedded_pg):
    c = _local(embedded_pg, hosts=("photos.example.org", "NAS.local"))
    for host in ("photos.example.org", "photos.example.org:8443", "nas.local:47800", "127.0.0.1:47800"):
        assert c.get("/api/v1/sources", headers={"Host": host}).status_code == 200, host
    ok = {"Host": "photos.example.org", "Origin": "https://photos.example.org"}
    assert c.get("/api/v1/sources", headers=ok).status_code == 200
    assert c.get("/api/v1/sources", headers={"Host": "evil.example"}).status_code == 403
    assert c.get("/api/v1/sources", headers={"Host": "photos.example.org.evil.example"}).status_code == 403
    bad = {"Host": "photos.example.org", "Origin": "https://evil.example"}
    assert c.get("/api/v1/sources", headers=bad).status_code == 403


@pytest.mark.unit
@pytest.mark.tc("DESK-065")
def test_desk_065_allowed_hosts_setting_is_a_list_of_names():
    from opagent_api.security import parse_allowed_hosts

    assert parse_allowed_hosts(None) == ()
    assert parse_allowed_hosts("") == ()
    assert parse_allowed_hosts(" Photos.Example.org , nas.local:8443,, https://x.example/ ") == (
        "photos.example.org",
        "nas.local",
        "x.example",
    )
    assert parse_allowed_hosts("*") == ()  # no wildcard: that would switch the check off


def _decide(m, headers):
    return m.client.post("/api/v1/approvals/nope/decision", json={"decision": "reject"}, headers=headers)


@pytest.mark.integration
@pytest.mark.tc("DESK-066")
def test_desk_066_decisions_refuse_cross_site_browser_requests(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path)
    assert _decide(m, UI).status_code == 404  # reached the route: the request id does not exist
    for extra in (
        {"Origin": "http://127.0.0.1:8080", "Sec-Fetch-Site": "same-origin"},
        {"Origin": "http://localhost:5173", "Sec-Fetch-Site": "same-origin"},  # the Vite dev server in front
        {"Sec-Fetch-Site": "none"},
    ):
        assert _decide(m, {**UI, **extra}).status_code == 404, extra
    for extra in (
        {"Origin": "https://evil.example"},
        {"Origin": "null"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
        {"Origin": "http://127.0.0.1:8080", "Sec-Fetch-Site": "cross-site"},
    ):
        r = _decide(m, {**UI, **extra})
        assert r.status_code == 403 and r.json()["code"] == "CSRF_CHECK_FAILED", extra
    # the other UI-only routes share the check: a cross-site page cannot mint a token either
    r = m.client.post("/api/v1/mcp/tokens", json={"name": "x"}, headers={**UI, "Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403 and r.json()["code"] == "CSRF_CHECK_FAILED"


@pytest.mark.integration
@pytest.mark.tc("DESK-066")
def test_desk_066_the_desktop_window_is_cross_origin_and_carries_the_token(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path, launch_token=TOKEN)
    window = {**m.ui, "Origin": "http://tauri.localhost", "Sec-Fetch-Site": "cross-site"}
    assert _decide(m, window).status_code == 404
    # the browser opened from the tray has a session cookie, not the token: it is held to the browser rules
    code = m.client.post("/api/v1/auth/handoff", headers=m.ui).json()["code"]
    m.client.get("/auth/handoff", params={"code": code}, follow_redirects=False)
    assert _decide(m, {**UI, "Sec-Fetch-Site": "same-origin"}).status_code == 404
    r = _decide(m, {**UI, "Sec-Fetch-Site": "cross-site"})
    assert r.status_code == 403 and r.json()["code"] == "CSRF_CHECK_FAILED"


@pytest.mark.integration
@pytest.mark.tc("DESK-067")
def test_desk_067_lan_mode_enforces_login_without_a_launch_token(embedded_pg):
    """Regression: with a LAN password but no launch token the guard stepped aside and nothing asked for a login."""
    app = create_app(dsn=embedded_pg.dsn, clock=FakeClock(), lan_password_hash=hash_password("correct horse"))
    c = TestClient(app, base_url="http://192.168.1.20:47800")
    assert c.get("/api/v1/capabilities").status_code == 401
    assert c.get("/api/v1/sources").status_code == 401
    assert c.get("/api/v1/sources", headers={"Authorization": "Bearer "}).status_code == 401
    assert c.get("/api/v1/sources", headers={"Authorization": "Bearer None"}).status_code == 401
    assert c.post("/worker-api/v1/heartbeat", json={"worker_id": "x"}).status_code == 401
    assert c.get("/api/v1/sources", headers={"Origin": "http://evil.example"}).status_code == 403
    assert c.post("/api/v1/auth/login", json={"password": "wrong"}).status_code == 401
    assert c.post("/api/v1/auth/login", json={"password": "correct horse"}).status_code == 200
    assert c.get("/api/v1/sources").status_code == 200
    assert c.post("/worker-api/v1/heartbeat", json={"worker_id": "x"}).status_code == 401  # never by cookie
