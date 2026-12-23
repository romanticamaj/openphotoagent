"""What an assistant may write into a plan's folders and file names (MCP-TOOL-043)."""

import pytest
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M


@pytest.fixture
def m(embedded_pg, tmp_path):
    x = M(embedded_pg.dsn, tmp_path, clock=FakeClock())
    x.ids = [x.add(f"2025/trip/{i}.jpg", caption="海邊", tags=("scene.beach",), category="travel") for i in range(2)]
    x.index()
    yield x
    x.eng.dispose()


def _args(template="{stem}{ext}", path=""):
    target = {"source": "sorted", "path": path}
    return {"scope": {"filters": {}}, "action": "copy", "target": target, "path_template": template}


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-TOOL-043")
def test_tool_043_names_no_disk_takes_are_refused_when_proposed(m):
    pat = m.token(["photos:read", "organize:propose"])

    def code(args):
        out = m.call(pat, "propose_organize", args)["result"]
        assert out["isError"], args
        return out["structuredContent"]

    for tpl in ("CON/{stem}{ext}", "NUL/{stem}{ext}", "a\nb/{stem}{ext}", "{taken_at:..}/{stem}{ext}"):
        sc = code(_args(tpl))
        assert sc["code"] == "TEMPLATE_INVALID" and "CON" in sc["message"], sc
    for tpl in ("gpj.\u202e{stem}{ext}", "a\u200b/{stem}{ext}", ".opagent-trash/{stem}{ext}"):
        assert code(_args(tpl))["code"] == "TEMPLATE_INVALID", tpl
    for path in (".opagent-trash", "x/.Opagent-Trash/y", "CON", "a\u2060b"):
        assert code(_args(path=path))["code"] == "PATH_INVALID", path
    m.sql("update search_doc set category = 'tra' || chr(8206) || 'vel' where asset_id=:a", a=m.ids[0])
    assert code(_args("{category}/{stem}{ext}"))["code"] == "CATEGORY_NAME_INVALID"
    assert m.sql("select count(*) from output_plan").scalar() == 0
    assert m.ok(pat, "propose_organize", _args())["summary"]["actions"] == 2  # the category is not in this one
