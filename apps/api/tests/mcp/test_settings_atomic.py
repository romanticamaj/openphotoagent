"""MCP-PREF-001/002. Check concurrent writes against real PostgreSQL with no network or stored credentials."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from opagent_db.schema import workspace
from opagent_testing.mcp_harness import M
from sqlalchemy import event, update

pytestmark = [pytest.mark.integration, pytest.mark.security]
SETTINGS = "/api/v1/mcp/settings"


@pytest.fixture
def app(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path)
    try:
        yield m
    finally:
        m.client.close()
        m.client.app.state.opa.engine.dispose()
        m.eng.dispose()


def _raw(m):
    return m.sql("select settings from workspace where id='default'").scalar_one()


def _race(m, left, right):
    # Stop both requests immediately before their first settings write. With a read/modify/write
    # implementation both have now read the old settings. PostgreSQL serializes the writes.
    go = Barrier(2, timeout=10)
    engine = m.client.app.state.opa.engine

    def meet(_conn, _cursor, statement, _params, _ctx, _many):
        if statement.lstrip().upper().startswith("UPDATE WORKSPACE SET"):
            go.wait()

    event.listen(engine, "before_cursor_execute", meet)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            a, b = pool.submit(left), pool.submit(right)
            return a.result(), b.result()
    finally:
        event.remove(engine, "before_cursor_execute", meet)


def _put(m, **values):
    r = m.client.put(SETTINGS, headers=m.ui, json=values)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.tc("MCP-PREF-001")
def test_concurrent_privacy_restrictions_both_remain_in_effect(app):
    m = app
    _put(m, enabled=True, media_policy="thumb_512", exif_free_text=False)
    _race(m, lambda: _put(m, enabled=False), lambda: _put(m, media_policy="none"))
    settings = m.client.get(SETTINGS, headers=m.ui).json()
    assert (settings["enabled"], settings["media_policy"], settings["exif_free_text"]) == (False, "none", False)
    denied = m.client.post("/mcp/v1/rpc", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert denied.status_code == 403 and denied.json()["code"] == "MCP_DISABLED"
    # An intentional later change to one key leaves the other restriction untouched.
    assert _put(m, enabled=True)["media_policy"] == "none"


@pytest.mark.tc("MCP-PREF-002")
@pytest.mark.parametrize(
    "key,method,path,patch,expected",
    [
        ("assistant", "PATCH", "/api/v1/assistant-settings", {"retention_days": 8}, {"retention_days": 8}),
        (
            "immich",
            "PUT",
            "/api/v1/integrations/immich",
            {"url": "https://demo.invalid/"},
            {"url": "https://demo.invalid"},
        ),
        ("faces", "POST", "/api/v1/faces/prompt/dismiss", {}, {"prompt_dismissed": True}),
    ],
)
def test_another_settings_writer_cannot_reset_mcp_or_be_reset_by_it(app, key, method, path, patch, expected):
    m = app
    with m.eng.begin() as c:
        c.execute(
            update(workspace).values(
                settings={"extra": {"version": 2}, "mcp": {"enabled": True, "future": 1}, key: {"other": 3}}
            )
        )

    def sibling():
        r = m.client.request(method, path, json=patch, headers=m.ui)
        assert r.status_code == 200, r.text

    _race(m, sibling, lambda: _put(m, enabled=False))
    assert _raw(m) == {"extra": {"version": 2}, "mcp": {"enabled": False, "future": 1}, key: {"other": 3, **expected}}


@pytest.mark.tc("MCP-PREF-002")
def test_dismissing_prompt_does_not_override_a_concurrent_face_opt_out(app):
    m = app

    # The concurrent write to a second field must not drop the explicit opt-out.
    def post(path, payload):
        r = m.client.post("/api/v1/faces/" + path, json=payload, headers=m.ui)
        assert r.status_code == 200, r.text

    _race(m, lambda: post("disable", {"delete": False}), lambda: post("prompt/dismiss", {}))
    assert _raw(m)["faces"] == {"enabled": False, "prompt_dismissed": True}


@pytest.mark.tc("MCP-PREF-002")
@pytest.mark.parametrize("seed", [{}, None, {"mcp": None}, {"mcp": {}, "keep": 1}])
def test_null_empty_and_unknown_configuration_fields(app, seed):
    m = app
    with m.eng.begin() as c:
        c.execute(update(workspace).values(settings=seed))
    _put(m, enabled=False)
    assert _raw(m) == {**(seed or {}), "mcp": {"enabled": False}}


@pytest.mark.tc("MCP-PREF-002")
def test_scalar_index_version_and_cross_key_policy_edits_never_clobber_each_other(app):
    from opagent_api.labels import retokenize
    from opagent_search.tokenize import TOKENIZER_VERSION

    m = app
    with m.eng.begin() as c:
        c.execute(update(workspace).values(settings={"search_tokenizer": "old", "mcp": {"enabled": True}}))
    _race(m, lambda: retokenize(m.client.app.state.opa), lambda: _put(m, enabled=False))
    assert _raw(m) == {"search_tokenizer": TOKENIZER_VERSION, "mcp": {"enabled": False}}


@pytest.mark.tc("MCP-PREF-002")
def test_raw_sql_null_and_explicit_replacement_on_a_connection_private_table(app):
    from opagent_api.db import write_setting
    from sqlalchemy import select, text

    # The current schema disallows SQL NULL. Exercise a nullable legacy column without altering that schema.
    with app.eng.begin() as c:
        c.execute(text("CREATE TEMP TABLE workspace (id text PRIMARY KEY, settings jsonb) ON COMMIT DROP"))
        c.execute(text("INSERT INTO workspace VALUES ('one', NULL), ('other', NULL)"))
        write_setting(c, "one", "mcp", {"enabled": False}, merge=True)
        write_setting(c, "one", "faces", {"sources": ["s"], "space_id": 1})
        write_setting(c, "one", "faces", {"enabled": False, "prompt_dismissed": True})
        assert c.scalar(select(workspace.c.settings).where(workspace.c.id == "one")) == {
            "mcp": {"enabled": False},
            "faces": {"enabled": False, "prompt_dismissed": True},
        }
        assert c.scalar(select(workspace.c.settings).where(workspace.c.id == "other")) is None
