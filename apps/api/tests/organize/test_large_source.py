"""Large catalogue IDs must not become one SQL parameter per photo."""

from types import SimpleNamespace

import pytest
from opagent_api import organize
from opagent_db.schema import engine_for

from .test_by_content import _setup


@pytest.mark.integration
@pytest.mark.tc("ORG-051")
@pytest.mark.parametrize("operation", ["known", "categories", "label"])
def test_large_source_cache_and_label_queries(embedded_pg, sandbox_tree, tmp_path, monkeypatch, operation):
    ids = [f"absent-{i}" for i in range(65536)]
    j = SimpleNamespace(params={"task_config": {"key": "example"}, "fingerprint": "test", "source_id": "s"})
    with engine_for(embedded_pg.dsn).begin() as c:
        if operation == "known":
            assert organize._known_ids(c, j, ids) == set()
        elif operation == "categories":
            monkeypatch.setattr(organize, "_source_assets", lambda *_: (SimpleNamespace(asset_id=k) for k in ids))
            assert organize._known_categories(c, j) == {}
        else:
            client, _ = _setup(embedded_pg.dsn, sandbox_tree.roots, tmp_path / "w")
            output = organize.start_label_job_in(
                client.app.state.opa, c, ids, only_unlabeled=True, priority="normal", origin={}
            )
            assert output["estimated_items"] == 0


@pytest.mark.integration
@pytest.mark.tc("ORG-052")
def test_large_job_cache_lookup_uses_bounded_parameters(embedded_pg, monkeypatch):
    from opagent_api import queue

    class LookupDone(Exception):
        pass

    def before_first_insert(_clock):
        raise LookupDone

    assets = [(f"photo-{i}", "src", f"{i}.jpg") for i in range(65536)]
    monkeypatch.setattr(queue, "uuid7", before_first_insert)
    # Exercise the real cache query, then stop before allocating or inserting 65k synthetic items.
    with engine_for(embedded_pg.dsn).begin() as c, pytest.raises(LookupDone):
        queue.create_label_items(c, None, "test", assets, {"key": "example"}, "fake")
