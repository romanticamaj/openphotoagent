"""Which image index answers: the one of the model the worker has, not merely the newest (SRCH-SEM-054)."""

import pytest
from opagent_api.search import active_space
from opagent_testing.mcp_harness import M


def _vectors(m, fingerprint, hashes):
    r = m.client.post(
        "/worker-api/v1/embeddings",
        json={
            "worker_id": "w1",
            "model_key": "fake",
            "fingerprint": fingerprint,
            "dim": 3,
            "items": [{"content_hash": h, "vec": [1.0, 0.0, 0.0]} for h in hashes],
        },
        headers=m.ui,
    )
    assert r.status_code == 200, r.text


def _worker_has(m, fingerprint):
    m.sql(
        "update worker set capabilities = capabilities || jsonb_build_object('models',"
        " jsonb_build_object('embed', cast(:f as text))) where id = 'w1'",
        f=fingerprint,
    )


@pytest.mark.integration
@pytest.mark.tc("SRCH-SEM-054")
def test_sem_054_the_index_of_the_model_in_use_answers(embedded_pg, tmp_path):
    """回歸：只挑最新的索引時，模型換過去又換回來（或別的程式寫了幾筆），搜尋就停在現在的模型問不了的那份。"""
    m = M(embedded_pg.dsn, tmp_path)
    try:
        for i in range(6):
            m.add(f"a/{i}.jpg")
        hashes = [r[0] for r in m.sql("select content_hash from asset order by id")]
        _vectors(m, "model-a", hashes)
        _vectors(m, "model-b", hashes[:2])  # newer, and only two photos

        def answering():
            with m.eng.begin() as c:
                return active_space(c).fingerprint

        _worker_has(m, "model-a")
        assert answering() == "model-a"
        assert m.client.get("/api/v1/search-index", headers=m.ui).json()["searchable"] == 6
        _worker_has(m, "model-b")
        assert answering() == "model-b"  # the one that can be asked, while it fills
        _worker_has(m, "model-c")  # nothing computed with it yet: the newest there is, as before
        assert answering() == "model-b"
    finally:
        m.eng.dispose()
