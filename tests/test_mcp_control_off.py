"""FREEFALL_MCP_CONTROL=0: the brain opens no control channel for MCP callers."""

import asyncio

import pytest

from freefall import server
from freefall.config import Config


@pytest.mark.parametrize("value,expected", [("0", False), (None, True)])
def test_control_channel_follows_the_setting(monkeypatch, tmp_path, value, expected):
    if value is None:
        monkeypatch.delenv("FREEFALL_MCP_CONTROL", raising=False)
    else:
        monkeypatch.setenv("FREEFALL_MCP_CONTROL", value)
    opened = []

    async def fake_control(*a, **k):
        opened.append(True)
        raise RuntimeError("opened")

    monkeypatch.setattr(server, "socket_path", lambda port: tmp_path / "c.sock")
    monkeypatch.setattr(server.asyncio, "start_unix_server", fake_control, raising=False)
    monkeypatch.setattr(server, "_start_windows_control", fake_control)

    async def run():
        try:
            async with asyncio.timeout(0.5):
                await server.serve("127.0.0.1", 0, Config(provider="fake:demo", data_dir=str(tmp_path)))
        except (TimeoutError, RuntimeError):
            pass

    asyncio.run(run())
    assert bool(opened) is expected
