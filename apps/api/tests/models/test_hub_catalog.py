"""Public model discovery is independent of the library and can be tested without a database."""

from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from opagent_api import permissions, routes_models
from opagent_registry.loader import load_registry

URL = "/api/v1/models/discover"
UI = {"X-OPA-UI": "1"}
ASK = {"online": True, "task": "video", "query": "Clipstral", "sort": "newest"}


@pytest.fixture
def hub(monkeypatch):
    reg = load_registry()
    app = FastAPI()
    app.state.opa = SimpleNamespace(registry=lambda: reg)
    app.include_router(routes_models.router, prefix="/api/v1")
    hf = SimpleNamespace(calls=[], reply=lambda _: httpx.Response(200, json=[]), reg=reg)

    async def exchange(_transport, request):
        hf.calls.append(request)
        return hf.reply(request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", exchange)
    with TestClient(app) as client:
        hf.client = client
        yield hf


def entry(repo, **overrides):
    return {
        "id": repo,
        "disabled": False,
        "private": False,
        "gated": False,
        "createdAt": "2026-11-18T10:39:58Z",
        "likes": 100,
        "downloads": 1_200,
        "pipeline_tag": "feature-extraction",
        "tags": ["video-text-retrieval", "safetensors", "license:apache-2.0"],
        **overrides,
    }


@pytest.mark.contract
@pytest.mark.tc("MDL-HUB-001")
def test_hub_discovery_only_sends_the_explicit_model_query(hub):
    row = entry(
        "mistralai/Mistral-Multimodal-Embed-1B",
        tags=["video-text-retrieval", "safetensors", "license:apache-2.0", "custom_code"],
        gated="manual",
        author="ignored",
        readme="untrusted",
        siblings=[{"rfilename": "weights.bin"}],
    )
    hub.reply = lambda _: httpx.Response(200, json=[row])
    result = hub.client.post(
        URL, headers={**UI, "Authorization": "Bearer local-secret", "Cookie": "id=private"}, json=ASK
    )
    assert result.status_code == 200, result.text
    [out] = hub.calls
    assert out.method == "GET" and str(out.url).split("?")[0] == "https://huggingface.co/api/models"
    assert not out.content and "authorization" not in out.headers and "cookie" not in out.headers
    assert "local-secret" not in str(out.url) and "private" not in str(out.headers)
    params = out.url.params
    assert set(params) == {"search", "filter", "limit", "direction", "sort", "expand"}
    assert params["filter"] == "video-text-retrieval" and params["search"] == "Clipstral"
    assert params["sort"] == "createdAt" and params["direction"] == "-1" and int(params["limit"]) <= 30
    assert {"tags", "gated", "createdAt", "pipeline_tag"} <= set(params.get_list("expand"))
    [item] = result.json()["items"]
    assert item["repo"] == row["id"] and item["created"] == "2026-11-18"
    assert item["formats"] == ["safetensors"] and item["license"] == "apache-2.0"
    assert item["gated"] is True and item["custom_code"] is True
    assert item["downloads"] == 1200 and item["likes"] == 100
    assert item["local_model"] is None and item["pipeline"] == "feature-extraction"
    assert all(word not in result.text for word in ("untrusted", "weights.bin", "ignored"))


@pytest.mark.security
@pytest.mark.tc("MDL-HUB-002")
def test_hub_discovery_is_ui_only_explicit_and_bounded(hub):
    assert permissions.required("POST", URL) == "model:manage"
    for headers in ({}, {**UI, "Authorization": "Bearer opagent_pat_fake"}):
        assert hub.client.post(URL, headers=headers, json=ASK).status_code == 403
    for bad in [
        {},
        {**ASK, "online": False},
        {**ASK, "task": "any"},
        {**ASK, "sort": "x"},
        {**ASK, "path": "photos"},
        *[{**ASK, "query": q} for q in ("https://example.com", "../docs", "C:/photos", "a/b/c", "x" * 130, "a?b=c")],
    ]:
        assert hub.client.post(URL, headers=UI, json=bad).status_code == 422, bad
    assert not hub.calls


@pytest.mark.contract
@pytest.mark.tc("MDL-HUB-003")
def test_suggestions_prioritise_pinned_builtins_without_trusting_hub_contents(hub):
    for vid in hub.reg.models["qwen3-vl-4b-instruct"].pin_state:
        hub.reg.models["qwen3-vl-4b-instruct"].pin_state[vid] = "unpinned"
    rows = [
        entry("fake/repo", likes=99999, downloads=99999, gated="auto"),
        entry("other/no-license", tags=["gguf"]),
        entry("Qwen/Qwen3-VL-4B-Instruct"),
        entry("Qwen/Qwen3-VL-8B-Instruct-GGUF", tags=["gguf", "license:apache-2.0"]),
        entry("user/siglip2-so400m-patch14-384", tags=["custom_code", "onnx", "license:mit"]),
        entry("other/unsafe", tags=["pytorch", "license:mit"]),
        entry("other/unknown", tags=None, createdAt="not-a-date", likes=-3, downloads="unexpected"),
        entry("Qwen/disabled", disabled=True),
        entry("Qwen/private", private=True),
        entry("invalid/.."),
        entry("other/model#x"),
        entry("other/<svg>"),
        entry("https://evil.example/model"),
    ]
    hub.reply = lambda _: httpx.Response(200, json=rows)
    r = hub.client.post(URL, headers=UI, json={**ASK, "task": "all", "query": "Qwen", "sort": "recommended"})
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert items[0]["local_model"] == "qwen3-vl-8b-instruct"
    assert items[0]["priority"] == "catalog"
    assert items[1]["repo"] == "Qwen/Qwen3-VL-4B-Instruct" and items[1]["priority"] == "documented"
    assert len(items) == 7 and all(row["local_model"] is None for row in items[1:])
    assert all(row["priority"] == "review" for row in items[2:])
    unknown = next(row for row in items if row["repo"] == "other/unknown")
    assert unknown["created"] is None and unknown["formats"] == [] and unknown["license"] is None
    assert unknown["downloads"] is None and unknown["likes"] is None


@pytest.mark.contract
@pytest.mark.tc("MDL-HUB-004")
def test_hub_unavailable_response_is_bounded_and_never_redirected(hub):
    def timeout(_):
        raise httpx.ReadTimeout("upstream-private")

    calls = [
        (lambda _: httpx.Response(302, headers={"location": "https://example.com/private"}), 502),
        (lambda _: httpx.Response(200, text="upstream-private"), 502),
        (lambda _: httpx.Response(200, json={"error": "upstream-private"}), 502),
        (lambda _: httpx.Response(200, json=["x" * 1_100_000]), 502),
        (lambda _: httpx.Response(429, text="upstream-private"), 429),
        (timeout, 504),
    ]
    for reply, status in calls:
        hub.reply = reply
        r = hub.client.post(URL, headers=UI, json=ASK)
        assert r.status_code == status and "upstream-private" not in r.text, r.text[:100]
    assert len(hub.calls) == len(calls)


@pytest.mark.security
@pytest.mark.tc("MDL-HUB-003")
def test_even_pinned_code_requiring_variants_do_not_qualify_for_a_hub_install_link(hub):
    for v in hub.reg.models["qwen3-vl-8b-instruct"].spec.variants:
        v.trust_remote_code = True
    repo = "Qwen/Qwen3-VL-8B-Instruct-GGUF"
    hub.reply = lambda _: httpx.Response(200, json=[entry(repo, tags=["gguf", "custom_code"])])
    r = hub.client.post(URL, headers=UI, json={**ASK, "query": repo})
    assert r.status_code == 200, r.text
    [remote] = r.json()["items"]
    assert remote["local_model"] is None and remote["priority"] == "review"


@pytest.mark.security
@pytest.mark.tc("MDL-HUB-009")
def test_variant_metadata_explicitly_reports_if_it_requires_running_code(hub, monkeypatch):
    m = hub.reg.models["qwen3-vl-8b-instruct"]
    v = m.spec.variant("q4_k_m")
    ctx = {"reg": hub.reg, "hw": None, "inst": {}, "consents": set(), "obs": {}}
    monkeypatch.setattr(
        routes_models, "compat", lambda *_args, **_kwargs: SimpleNamespace(to_dict=lambda: {"fits_now": True})
    )
    for requires_code in (True, False):
        v.trust_remote_code = requires_code
        assert routes_models._variant_view(m, v.id, ctx).get("trust_remote_code") is requires_code


@pytest.mark.contract
@pytest.mark.tc("MDL-HUB-003")
def test_exact_repo_takes_precedence_over_newer_derivatives_in_the_same_priority(hub):
    hub.reply = lambda _: httpx.Response(
        200,
        json=[
            entry("others/new-clipstral-1B", createdAt="2026-12-01T00:00:00Z"),
            entry("example/Clipstral-1B"),
        ],
    )
    r = hub.client.post(URL, headers=UI, json={**ASK, "query": "clipstral-1b", "sort": "recommended"})
    assert r.json()["items"][0]["repo"] == "example/Clipstral-1B"


@pytest.mark.security
@pytest.mark.tc("MDL-HUB-010")
def test_recognisable_media_names_are_never_forwarded_to_the_hub(hub):
    for value in ("IMG_3456.JPEG", "personal/DSC03332.NEF", "trips/family.mp4", "Family Portrait.HEIC", "Raw.DNG"):
        r = hub.client.post(URL, headers=UI, json={**ASK, "query": value})
        assert r.status_code == 422, value
    assert not hub.calls


@pytest.mark.security
@pytest.mark.tc("MDL-HUB-010")
def test_discovery_rejects_media_with_extra_words_and_recognisable_pasted_keys_before_connecting(hub):
    for value in (
        "IMG_1056.jpg cat",
        "camera.MXF",
        "legacy.xmp",
        "hf_" + "X" * 30,
        "opagent_pat_" + "X" * 24,
        "Bearer hf_" + "X" * 30,
    ):
        r = hub.client.post(URL, headers=UI, json={**ASK, "query": value})
        assert r.status_code == 422 and value not in r.text
    assert not hub.calls


@pytest.mark.contract
@pytest.mark.tc("MDL-HUB-005")
def test_newest_uses_the_full_creation_time_across_same_day_releases(hub):
    hub.reply = lambda _: httpx.Response(
        200,
        json=[
            entry("others/older", downloads=1000, createdAt="2026-12-01T08:00:00Z"),
            entry("example/latest", downloads=0, createdAt="2026-12-01T19:14:01Z"),
        ],
    )
    r = hub.client.post(URL, headers=UI, json=ASK)
    assert r.json()["items"][0]["repo"] == "example/latest"


@pytest.mark.contract
@pytest.mark.tc("MDL-HUB-005")
def test_browse_across_tasks_merges_duplicates_and_ranks_by_selected_metric(hub):
    def reply(req):
        key = req.url.params["filter"]
        return httpx.Response(
            200,
            json=[
                entry("a/shared", downloads=33, createdAt="2026-09-01T09:00:00Z"),
                entry(f"b/{key}", downloads=42 if key == "video-text-retrieval" else 5),
            ],
        )

    hub.reply = reply
    r = hub.client.post(URL, headers=UI, json={"online": True, "task": "all", "query": "", "sort": "downloads"})
    assert r.status_code == 200, r.text
    assert {x.url.params["filter"] for x in hub.calls} == {
        "image-text-to-text",
        "zero-shot-image-classification",
        "video-text-retrieval",
    }
    assert all(x.url.params["sort"] == "downloads" and "search" not in x.url.params for x in hub.calls)
    assert [x["downloads"] for x in r.json()["items"]] == [42, 33, 5, 5]


@pytest.mark.contract
@pytest.mark.tc("MDL-HUB-011")
def test_altered_derivatives_come_after_the_others_when_recommending(hub):
    """回歸: searching qwen, the first ones recommended were abliterated and uncensored derivatives."""
    rows = [
        entry("someone/Qwen4-9B-abliterated-GGUF", createdAt="2026-12-20T00:00:00Z"),
        entry("someone/Qwen4-9B-Uncensored", createdAt="2026-12-19T00:00:00Z"),
        entry("Qwen/Qwen4-9B", createdAt="2026-10-01T00:00:00Z", tags=["safetensors"]),
        entry("Qwen/Qwen4-4B", createdAt="2026-11-01T00:00:00Z"),
    ]
    hub.reply = lambda _: httpx.Response(200, json=rows)
    ask = {"online": True, "query": "qwen", "task": "all"}
    got = [i["repo"] for i in hub.client.post(URL, json={**ask, "sort": "recommended"}, headers=UI).json()["items"]]
    assert got == ["Qwen/Qwen4-4B", "Qwen/Qwen4-9B", rows[0]["id"], rows[1]["id"]]
    # asked for by date it is by date: nothing is hidden or moved
    newest = [i["repo"] for i in hub.client.post(URL, json={**ask, "sort": "newest"}, headers=UI).json()["items"]]
    assert newest[0] == rows[0]["id"] and len(newest) == 4
