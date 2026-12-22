"""Labels for a whole selection at once (09b LABEL-020..023): the same rows as one photo at a time, in statements that do
not grow in number with the photos."""

import json
import time
from datetime import UTC, datetime, timedelta

import pytest
from opagent_api import labels
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M
from sqlalchemy import event, text

from . import per_photo

NOW = datetime(2026, 12, 23, 4, 5, tzinfo=UTC)
CUSTOM = {"preset": "custom", "categories": [{"key": "c1", "name": "寵物", "description": ""}]}
STAGES = {"embedding": {"category": "food", "confidence": 0.41}, "hints": []}


@pytest.fixture
def m(embedded_pg, tmp_path):
    x = M(embedded_pg.dsn, tmp_path, clock=FakeClock(NOW))
    yield x
    x.eng.dispose()


def said(m, aid, n, status="corrected", job=None, at=0, **corrected):
    """A review; ``at``: hours ago it was answered, None for one with no time."""
    m.sql(
        "insert into review(id, asset_id, job_id, status, reason, source, suggested, corrected, created_at, resolved_at)"
        " values (:i, :a, :j, :s, 'x', 'inline', :g, :c, :n, :r)",
        i=f"rv{aid}-{n}",
        a=aid,
        j=job,
        s=status,
        g=json.dumps({"category": "events", "confidence": 0.4}),
        c=json.dumps(corrected) if corrected else None,
        n=NOW - timedelta(days=9, minutes=n),
        r=None if at is None or status == "pending" else NOW - timedelta(hours=at + 1),
    )


def library(m, copies=1):
    """Every way a photo can be labelled, dated, stored and peopled."""
    other = m.add("other.jpg", thumb=False)
    for j, p in (("general", {"preset": "by-content-12"}), ("mine", CUSTOM), ("plain", {})):
        m.sql(
            "insert into job(id, workspace_id, kind, status, params) values (:i, 'default', 'label', 'done', :p)",
            i=j,
            p=json.dumps(p),
        )
        m.sql(
            "insert into job_item(id, job_id, asset_id, root_alias, rel, status) values (:i, :i, :a, 'x', 'x', 'done')",
            i=j,
            a=other,
        )
    m.client.post("/api/v1/faces/enable", json={"consent": True, "consent_text_version": "v1"}, headers=m.ui)
    for p, status, into in (("p1", "named", None), ("p2", "ignored", None), ("p3", "unnamed", "p1")):
        m.sql(
            "insert into person(id, workspace_id, origin, status, created_by, merged_into) values"
            " (:i, 'default', 'cluster', :s, 'system', :m)",
            i=p,
            s=status,
            m=into,
        )
    kinds = {}
    for copy in range(copies):
        for kind in KINDS:
            aid = m.add(f"2025/旅行 {kind}/IMG_{copy}.jpg", caption="海邊的夕陽 with a Cat", tags=("貓", "scene.beach", "怪標籤"), thumb=False)  # fmt: skip
            m.sql("update result set category='landscape' where asset_id=:a", a=aid)
            KINDS[kind](m, aid)
            kinds.setdefault(kind, []).append(aid)
    m.index()
    return kinds


def another(m, aid, item, at, **kw):
    v = {"category": "pets", "caption": "later", "tags": ["狗"], "raw": {}, "conf": 0.9, **kw}
    m.sql(
        "insert into result(id, asset_id, task_config_hash, model_fingerprint, job_item_id, task_type, category,"
        " confidence, caption, tags, raw, created_at) values (:i, :a, :i, 'f', :j, 'classify', :c, :f, :p, :t, :r, :n)",
        i=f"res{aid}-{item}-{at}",
        a=aid,
        j=item,
        c=v["category"],
        f=v["conf"],
        p=v["caption"],
        t=json.dumps(v["tags"]) if v["tags"] is not None else None,
        r=json.dumps(v["raw"]),
        n=datetime.now(UTC) + timedelta(hours=at),  # noqa: TID251 - later than the column's now()
    )


def person(m, aid, pid, state, tier=2, suggested=None):
    fid = f"f{aid}-{pid}-{suggested}"
    m.sql(
        "insert into face(id, workspace_id, asset_id, bbox, det_score, quality, quality_tier, person_id, state)"
        " values (:i, 'default', :a, '{0,0,1,1}', 0.9, '{}', :tier, :p, :s)",
        i=fid,
        a=aid,
        tier=tier,
        p=pid,
        s=state,
    )
    if suggested:
        m.sql(
            "insert into face_assignment(id, face_id, person_id, kind, method, actor)"
            " values (:i, :i, :p, 'suggested', 'online', 'worker')",
            i=fid,
            p=suggested,
        )


def place(m, aid, rel, missing=False):
    m.sql(
        "insert into asset_location(id, asset_id, source_id, rel_path, mtime, missing, size)"
        " values (:i, :a, :s, :r, now(), :m, 1)",
        i=f"zz{aid}-{rel}",
        a=aid,
        s=m.inbox,
        r=f"{rel}/{aid}.jpg",
        m=missing,
    )


def both_pending(m, a):
    said(m, a, 1, "pending", job="general")
    said(m, a, 2, "pending", job="mine")
    said(m, a, 3, "pending", job="plain")
    said(m, a, 4, "pending")


def everyone(m, a):
    person(m, a, "p1", "auto")
    person(m, a, "p2", "confirmed")
    person(m, a, "p3", "auto", tier=0)
    person(m, a, None, "suggested", suggested="p1")


KINDS = {
    "model only": lambda m, a: None,
    "no result": lambda m, a: m.sql("delete from result where asset_id=:a", a=a),
    "two results": lambda m, a: another(m, a, "general", 1),
    "a custom job later": lambda m, a: another(m, a, "mine", 1, category="c1"),
    "stages": lambda m, a: another(m, a, None, 1, category="food", conf=0.41, raw={"output": {"stages": STAGES}}),
    "nothing in the result": lambda m, a: another(m, a, None, 1, category=None, conf=None, caption=None, tags=None),
    "odd text": lambda m, a: another(
        m, a, None, 1, caption='「引號」 "a\\b" 🙂\u2028 \'; {x} %s :y', tags=["", " 貓 ", "a,b", "{c}"]
    ),
    "category said": lambda m, a: said(m, a, 1, category="pets"),
    "tags said": lambda m, a: said(m, a, 1, tags=["狗", "dog"]),
    "tags cleared": lambda m, a: said(m, a, 1, tags=[]),
    "caption said": lambda m, a: said(m, a, 1, caption="我寫的說明"),
    "each said apart": lambda m, a: [
        said(m, a, 1, at=5, category="pets", tags=["貓"]),
        said(m, a, 2, at=3, tags=["狗"]),
        said(m, a, 3, at=2, caption="後來寫的"),
        said(m, a, 4, at=None, category="food"),
        said(m, a, 5, at=1, note="only a note"),
    ],
    "same moment": lambda m, a: [said(m, a, 1, category="pets"), said(m, a, 2, category="food")],
    "approved": lambda m, a: said(m, a, 1, "approved", job="general"),
    "odd correction": lambda m, a: said(m, a, 1, tags="no list", caption=7),
    "said in a custom job": lambda m, a: said(m, a, 1, job="mine", category="c1", tags=["私人"]),
    "custom and general": lambda m, a: [
        said(m, a, 1, at=1, job="mine", category="c1"),
        said(m, a, 2, at=4, job="general", category="food"),
    ],
    "skipped": lambda m, a: said(m, a, 1, "skipped", job="general"),
    "pending": both_pending,
    "people": everyone,
    "two places": lambda m, a: place(m, a, "別處/深/一點/b.jpg"),
    "one place missing": lambda m, a: place(m, a, "gone/b.jpg", missing=True),
    "nowhere": lambda m, a: m.sql("delete from asset_location where asset_id=:a", a=a),
    "at the root": lambda m, a: m.sql("update asset_location set rel_path=asset_id||'.jpg' where asset_id=:a", a=a),
    "no date": lambda m, a: m.sql("update asset set taken_at=null, local_at='2024-02-29 23:30' where id=:a", a=a),
    "no date at all": lambda m, a: m.sql("update asset set taken_at=null, local_at=null where id=:a", a=a),
}


def written(m, do):
    """Every row ``do`` leaves behind, without what is new each time (ids, the moment). Nothing is kept."""
    st = m.client.app.state.opa
    with st.engine.connect() as c:
        t = c.begin()
        seen = c.execute(text("select coalesce(max(id), 0) from event")).scalar_one()
        queued = c.execute(text("select coalesce(max(id), 0) from index_outbox")).scalar_one()
        do(st, c)
        docs = c.execute(
            text("select to_jsonb(d) - 'updated_at' - 'first_indexed_at' from search_doc d order by asset_id")
        )
        out = {"docs": docs.scalars().all()}
        q = "select asset_id, job_id, result_id, status, reason, source, suggested, corrected, resolved_at, id like 'rv%' from review"
        out["reviews"] = sorted(map(repr, c.execute(text(q)).tuples()))
        events = c.execute(text("select kind, payload from event where id > :i"), {"i": seen}).tuples()
        out["events"] = sorted(map(repr, events))
        q = "select asset_id, processed_at is null from index_outbox where id > :i"
        out["outbox"] = sorted(c.execute(text(q), {"i": queued}).tuples().all())
        q = "select asset_id from review where id not like 'rv%' order by id"
        out["order"] = c.execute(text(q)).scalars().all()  # the history has them in the order of the selection
        t.rollback()
    return out


@pytest.mark.integration
@pytest.mark.tc("LABEL-020")
@pytest.mark.parametrize("faces", [True, False])
@pytest.mark.parametrize("category, tags", [("travel", None), (None, ["animal.cat", "家庭旅行"]), ("pets", ["貓"])])
def test_label_020_a_batch_writes_what_one_photo_at_a_time_wrote(m, category, tags, faces, monkeypatch):
    kinds = library(m, copies=2)
    if not faces:
        m.client.post("/api/v1/faces/disable", json={"delete": False}, headers=m.ui)
    ids = [a for aids in kinds.values() for a in aids[:1]][::-1]  # the second of each kind is not chosen
    one = written(m, lambda st, c: per_photo.batch(st, c, ids, category, tags))
    monkeypatch.setattr(labels, "BATCH", 7)
    many = written(m, lambda st, c: labels.label_many(st, c, ids, category, tags, reason="batch"))
    assert many == one
    before = written(m, lambda st, c: None)
    assert many["docs"] != before["docs"] and len(many["order"]) == len(ids)


@pytest.mark.integration
@pytest.mark.tc("LABEL-020")
def test_label_020_the_whole_index_is_the_same_too(m):
    """The outbox is drained this way for every change, not only for a batch of labels."""
    ids = [a for aids in library(m).values() for a in aids]
    q = text("insert into index_outbox(asset_id) select unnest(cast(:i as text[]))")

    def again(drain):
        def do(st, c):
            c.execute(text("delete from search_doc"))
            c.execute(q, {"i": [*ids, ids[0]]})
            drain(c)

        return written(m, do)

    assert again(labels.drain_index) == again(per_photo.drain)


@pytest.mark.integration
@pytest.mark.tc("LABEL-021")
def test_label_021_the_number_of_statements_does_not_follow_the_number_of_photos(m):
    ids = [m.add(f"a/{i}.jpg", tags=("貓",), category="pets", thumb=False) for i in range(60)]
    m.index()
    said(m, ids[0], 1, "pending")
    n = []
    event.listen(m.client.app.state.opa.engine, "before_cursor_execute", lambda *a: n.append(a[2]))

    def cost(some, **body):
        sid = m.client.post("/api/v1/selections", json={"asset_ids": some}, headers=m.ui).json()["id"]
        n.clear()
        r = m.client.post(f"/api/v1/selections/{sid}/labels", json=body, headers=m.ui)
        assert r.json() == {"updated": len(some)}
        return len(n)

    for body in ({"category": "travel"}, {"tags": ["家庭"]}):
        assert cost(ids[1:4], **body) == cost(ids[4:], **body) <= 25


@pytest.mark.integration
@pytest.mark.tc("LABEL-022")
def test_label_022_reviews_of_a_photo_are_found_by_index(m):
    q = "select indexdef from pg_indexes where tablename = 'review'"
    assert any("(asset_id" in d for d in m.sql(q).scalars())


@pytest.mark.integration
@pytest.mark.perf
@pytest.mark.tc("PERF-010")
def test_perf_010_labels_for_five_thousand_photos(m):
    """Took 30 s and grew with the square of the photos: 3,214 of them reached the 30 s limit of E2E-SEL-001 in CI."""
    n = 5000
    m.sql(
        "insert into asset(id, workspace_id, content_hash, size_bytes, taken_at, width, height) select 'b'||g,"
        " 'default', 'h'||g, 1, timestamptz '2022-01-01Z' + g * interval '1 hour', 4, 3 from generate_series(1, :n) g",
        n=n,
    )
    m.sql(
        "insert into asset_location(id, asset_id, source_id, rel_path, mtime, missing, size) select 'l'||g, 'b'||g, :s,"
        " '2022/trip '||(g % 40)||'/IMG_'||g||'.jpg', now(), false, 1 from generate_series(1, :n) g",
        n=n,
        s=m.src,
    )
    m.sql(
        "insert into result(id, asset_id, task_config_hash, model_fingerprint, task_type, category, confidence, caption,"
        " tags, raw) select 'r'||g, 'b'||g, 'c', 'f', 'classify', 'landscape', 0.95, '海邊的夕陽 photo '||g,"
        " '[\"beach\"]', '{}' from generate_series(1, :n) g",
        n=n,
    )
    sid = m.client.post("/api/v1/selections", json={"asset_ids": [f"b{g}" for g in range(1, n + 1)]}, headers=m.ui)
    url = f"/api/v1/selections/{sid.json()['id']}/labels"
    for body in ({"category": "travel"}, {"tags": ["家庭旅行"]}):
        t0 = time.perf_counter()
        assert m.client.post(url, json=body, headers=m.ui).json() == {"updated": n}
        assert time.perf_counter() - t0 < 5.0
