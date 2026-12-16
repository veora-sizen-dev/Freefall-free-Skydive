"""Adaptive reasoning (#1461): fast effort by default, escalate on risk.

Offline only: fake providers/deciders record what they were asked; the
loopback decider is exercised through httpx.MockTransport.
"""

import asyncio
import json
from contextlib import contextmanager
from unittest.mock import patch

import httpx
import pytest

from freefall.brain import Brain, BrainConfig
from freefall.brain.loop import _stream_with_effort
from freefall.capture.ring import FrameRing
from freefall.clock import SessionClock, ActionTiming
from freefall.config import Config
from freefall.decide.base import Question
from freefall.decide.fake import FakeDecider
from freefall.decide.http_decider import HttpDecider
from freefall.providers.fake import FakeProvider
from freefall.providers.openai_compatible import OpenAICompatibleProvider
from freefall.safety.gate import SafetyGate
from freefall.types import DisplayGeometry, Frame, Message

DISPLAY = DisplayGeometry(1, 0, 0, 1512, 982, 2.0)
FRAME = Frame(b"\xff\xd8jpeg", 1280, 831, 0.0, display=DISPLAY)


def make_brain(provider, decider=None, **cfg):
    from freefall.act.executor import Executor
    from freefall.act.quartz import DryRunBackend
    from freefall.safety.killswitch import KillSwitch

    clock = SessionClock()
    ring = FrameRing()
    ring.push(Frame(FRAME.jpeg, FRAME.width, FRAME.height, clock.now(), display=DISPLAY))
    backend = DryRunBackend()
    ks = KillSwitch()
    decider = decider or FakeDecider({"risk": 0, "step_done": 0.9})
    brain = Brain(
        provider=provider,
        decider=decider,
        ring=ring,
        executor=Executor(backend, clock, ks),
        gate=SafetyGate(decider),
        clock=clock,
        killswitch=ks,
        config=BrainConfig(max_turns=3, **cfg),
        printer=lambda msg: None,
    )
    return brain, backend


def test_router_fast_by_default_escalates_on_risk_words_and_prior_confirm():
    provider = FakeProvider(script='done "ok"\n')
    brain, _ = make_brain(provider, adaptive_reasoning=True, reasoning_effort="", reasoning_effort_high="medium")
    assert brain._turn_reasoning_effort("scroll down") == "none"
    assert brain._turn_reasoning_effort("delete the file") == "medium"
    assert brain._turn_reasoning_effort("send the payment") == "medium"
    # Previous turn confirmed -> this turn thinks harder even for a benign task.
    t = ActionTiming(1, 1, "click 1 1", 0.0, 0.0, 0.0, 0.0, 0.0)
    t.extra["verdict"] = "confirm"
    brain.timings.append(t)
    assert brain._turn_reasoning_effort("scroll down") == "medium"
    # Adaptive off: always "" (provider default), whatever the task.
    brain2, _ = make_brain(provider, adaptive_reasoning=False)
    assert brain2._turn_reasoning_effort("delete the file") == ""


def test_turn_runs_at_none_and_escalates_only_when_flagged():
    async def go(task, **cfg):
        provider = FakeProvider(script='click 10 10\ndone "ok"\n', chunk=5)
        seen = []
        orig = provider.stream

        async def spy(messages, *, images=(), tools=(), max_tokens=800, reasoning_effort=None):
            seen.append(reasoning_effort)
            async for chunk in orig(messages, images=images, tools=tools, max_tokens=max_tokens):
                yield chunk

        provider.stream = spy
        brain, backend = make_brain(provider, adaptive_reasoning=True, **cfg)
        result = await brain.run(task)
        return result, seen, backend

    result, seen, backend = asyncio.run(go("scroll down"))
    assert result.status == "done" and seen == ["none"]
    result, seen, backend = asyncio.run(go("delete the file"))
    assert seen == ["medium"]
    result, seen, backend = asyncio.run(go("scroll down", reasoning_effort="low", reasoning_effort_high="high"))
    assert seen == ["low"]


def test_stream_with_effort_skips_providers_without_the_kwarg():
    provider = FakeProvider(script='done "ok"\n')
    out = asyncio.run(_collect(_stream_with_effort(provider, [Message("user", "hi")], (), 100, "low")))
    assert out == 'done "ok"\n'


async def _collect(stream):
    return "".join([c async for c in stream])


def test_openai_compatible_payload_per_call_effort_wins():
    msgs = [Message("user", "hi")]
    p = OpenAICompatibleProvider("m", None, "http://127.0.0.1:8095/v1", reasoning_effort="low")
    assert p.payload(msgs, [], 10)["reasoning_effort"] == "low"
    assert p.payload(msgs, [], 10, reasoning_effort="none")["reasoning_effort"] == "none"
    assert p.payload(msgs, [], 10, reasoning_effort="medium")["reasoning_effort"] == "medium"
    # Ollama think_off still wins for its native shape at effort none.
    q = OpenAICompatibleProvider("m", None, "http://127.0.0.1:11434/v1", think_off=True)
    body = q.payload(msgs, [], 10, reasoning_effort="none")
    assert body["reasoning_effort"] == "none" and body["think"] is False
    body = q.payload(msgs, [], 10, reasoning_effort="medium")
    assert body["reasoning_effort"] == "medium" and body["think"] is True


@contextmanager
def mock_client(handler):
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    with patch("freefall.decide.http_decider.client", return_value=client):
        yield client


GOOD = {
    "answers": {
        "addressed_to_agent": {"type": "noul", "noul": 0.91},
        "target": {"type": "choice", "choice": "b", "probabilities": {"a": 0.2, "b": 0.8}},
        "risk": {"type": "score", "score": 3.2, "probabilities": {"0": 0.1, "4": 0.7}},
    }
}
QUESTIONS = [
    Question("addressed_to_agent", "predicate", "Is it for the assistant?"),
    Question("target", "choice", "Which?", ["a", "b"]),
    Question("risk", "score", "Risk?", levels=5),
]


def test_http_decider_answers_all_three_kinds():
    seen = []

    def handle(request):
        seen.append(request)
        return httpx.Response(200, json=GOOD)

    with mock_client(handle):
        answers = asyncio.run(HttpDecider().decide(QUESTIONS, text="hi"))
    by_name = {a.name: a for a in answers}
    assert by_name["addressed_to_agent"].probability == pytest.approx(0.91)
    assert by_name["target"].choice == "b"
    assert by_name["risk"].score == pytest.approx(3.2)
    assert all(a.backend.startswith("http:") for a in answers)
    body = json.loads(seen[0].content)
    assert body["questions"]["addressed_to_agent"]["type"] == "noul"
    assert seen[0].url.path == "/v1/systemone"
    assert "authorization" not in seen[0].headers


def test_http_decider_refuses_non_loopback_and_screenshot_only():
    with pytest.raises(ValueError, match="loopback"):
        HttpDecider(base_url="https://example.com/v1")
    with mock_client(lambda r: httpx.Response(200, json=GOOD)):
        with pytest.raises(ValueError, match="text only"):
            asyncio.run(HttpDecider().decide(QUESTIONS[:1], images=[FRAME]))


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(500, text="boom"),
        httpx.Response(200, content=b""),
        httpx.Response(200, json={}),
        httpx.Response(200, json={"answers": {"risk": {"type": "score", "score": 99}}}),
    ],
)
def test_http_decider_malformed_fails_closed(reply):
    from freefall.decide.base import MalformedDecision

    with mock_client(lambda r: reply), pytest.raises(MalformedDecision):
        asyncio.run(HttpDecider().decide([QUESTIONS[2]], text="hi"))


def test_http_decider_via_registry_and_config(monkeypatch):
    from freefall.decide import get_decider

    monkeypatch.setenv("FREEFALL_HTTP_BASE_URL", "http://127.0.0.1:8199/v1")
    d = get_decider("http", Config())
    assert d.name == "http:laya" and d.base_url == "http://127.0.0.1:8199/v1"
    from freefall.cli import _key_vendor

    assert _key_vendor("http") is None
    from freefall.safety import egress

    assert egress.is_local("decider", "http", Config())
