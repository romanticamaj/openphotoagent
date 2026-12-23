"""A model that thinks until ``max_tokens`` answers nothing (classifier-eval-2026-12 §5: Qwen3.5 on the shipped flags).
That is a parse failure the caller can see, never a photo quietly filed under "other"."""

import asyncio
import json

import httpx
import pytest
from opagent_adapters import openai_compat
from opagent_adapters.openai_compat import OpenAICompatAdapter
from opagent_inference.types import BatchRequest, ImageInput, InferenceError

GOOD = json.dumps({"caption": "a cat", "tags": ["cat"], "category": "pets", "confidence": "high"})
CUT = '{"caption":"a cat on a sofa","tags":["cat"],"category":"pe'


def _serve(monkeypatch, replies: list[dict]):
    """The adapter against canned chat completions, through its real HTTP path."""
    sent: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json={"choices": [replies[min(len(sent), len(replies)) - 1]]})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        openai_compat.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw)
    )
    a = OpenAICompatAdapter("http://127.0.0.1:1", structured_output="json_schema")
    a.loaded = True
    return a, sent


def _run(a):
    req = BatchRequest(
        task_type="classify",
        items=[ImageInput(item_id="a1", content_hash="h1", data=b"\xff\xd8jpeg")],
        variables={"categories": ["people", "pets"]},
    )
    return asyncio.run(a.run_batch(req))


@pytest.mark.unit
@pytest.mark.tc("INF-JSON-014")
@pytest.mark.parametrize("content", [None, "", "  \n"])
def test_inf_json_014_an_answer_spent_on_thinking_is_a_parse_failure(monkeypatch, content):
    spent = {"finish_reason": "length", "message": {"content": content, "reasoning_content": "Let me look at ..."}}
    a, sent = _serve(monkeypatch, [spent])
    with pytest.raises(InferenceError) as e:
        _run(a)
    assert e.value.code == "BAD_INPUT" and not e.value.retryable
    assert "OutputParseError" in str(e.value) and "reasoning" in str(e.value)  # says what to look at
    assert "None" not in str(e.value)
    assert len(sent) == 2 and sent[1]["temperature"] == 0  # the one "JSON only" retry (INF-JSON-003), then it stops


@pytest.mark.unit
@pytest.mark.tc("INF-JSON-014")
def test_inf_json_014_an_empty_first_answer_can_still_be_rescued_by_the_retry(monkeypatch):
    a, sent = _serve(
        monkeypatch,
        [
            {"finish_reason": "length", "message": {"content": None}},
            {"finish_reason": "stop", "message": {"content": GOOD}},
        ],
    )
    [out] = _run(a)
    assert out.category == "pets" and out.raw["retried"] is True and len(sent) == 2


@pytest.mark.unit
@pytest.mark.tc("INF-JSON-015")
def test_inf_json_015_a_category_cut_mid_word_is_asked_again(monkeypatch):
    """json-repair closes ``"category":"pe`` into a value outside the enum: that used to become "other" silently."""
    a, sent = _serve(
        monkeypatch,
        [
            {"finish_reason": "length", "message": {"content": CUT}},
            {"finish_reason": "stop", "message": {"content": GOOD}},
        ],
    )
    [out] = _run(a)
    assert out.category == "pets" and out.raw["retried"] is True and out.raw["flags"] == []
    assert len(sent) == 2


@pytest.mark.unit
@pytest.mark.tc("INF-JSON-015")
def test_inf_json_015_cut_twice_is_a_parse_failure_not_other(monkeypatch):
    a, sent = _serve(monkeypatch, [{"finish_reason": "length", "message": {"content": CUT}}])
    with pytest.raises(InferenceError) as e:
        _run(a)
    assert e.value.code == "BAD_INPUT" and "OutputParseError" in str(e.value) and len(sent) == 2


@pytest.mark.unit
@pytest.mark.tc("INF-JSON-015")
def test_inf_json_015_a_whole_answer_with_an_unknown_category_is_still_other_with_a_flag(monkeypatch):
    """INF-JSON-004 is unchanged: only an answer that also needed repair is distrusted."""
    whole = json.dumps({"caption": "x", "tags": [], "category": "vehicles", "confidence": "low"})
    a, sent = _serve(monkeypatch, [{"finish_reason": "stop", "message": {"content": whole}}])
    [out] = _run(a)
    assert out.category == "other" and out.raw["flags"] == ["enum_violation"] and len(sent) == 1
