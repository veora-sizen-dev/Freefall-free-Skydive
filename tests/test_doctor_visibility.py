"""Doctor must explain pointer/cursor visibility, and probe the configured server.

Regression: a user with oMLX on :8095 saw no Freefall pointer/cursor and
doctor reported "no model reachable" because only :11434/:1234/:8000 were
probed, and nothing explained that the companion cursor needs the app +
a listening brain while the `point` lane needs an explicit pointer model.
"""

import asyncio

import httpx

from freefall.cli import _local_servers, visibility_report
from freefall.config import Config

MODELS = {"object": "list", "data": [{"id": "qwen4-35b-a3b-oq4e-mtp"}]}


def test_local_servers_probes_configured_openai_compatible_port():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.port == 8095:
            return httpx.Response(200, json=MODELS)
        return httpx.Response(200, json=MODELS)

    cfg = Config(provider="openai-compatible:qwen4-35b-a3b-oq4e-mtp")
    # Point the vendor at the oMLX port the way user config does.
    cfg.base_urls = {**cfg.base_urls, "openai-compatible": "http://127.0.0.1:8095/v1"}
    status = dict(asyncio.run(_local_servers(cfg, transport=httpx.MockTransport(handler))))
    assert status["openai-compatible"] == "reachable at http://127.0.0.1:8095/v1 (1 models)"


def test_local_servers_skips_configured_probe_when_unconfigured():
    cfg = Config(provider="openrouter:google/gemini-3.1-flash-lite")
    status = dict(
        asyncio.run(_local_servers(cfg, transport=httpx.MockTransport(lambda r: httpx.Response(200, json=MODELS))))
    )
    assert "openai-compatible" not in status


def test_visibility_report_pointer_off_brain_down():
    lines = visibility_report(Config(pointer=""), brain_up=False)
    text = "\n".join(lines)
    assert "Pointer lane: off" in text
    assert "FREEFALL_POINTER=dexter" in text
    assert "NOTHING TO DRAW ON" in text
    assert "freefall serve" in text


def test_visibility_report_pointer_on_brain_up():
    lines = visibility_report(Config(pointer="dexter"), brain_up=True)
    text = "\n".join(lines)
    assert "Pointer lane: on (dexter)" in text
    assert "companion cursor" in text.lower()
    assert "NOTHING TO DRAW ON" not in text
