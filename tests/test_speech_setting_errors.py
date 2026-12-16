"""A speech setting the brain cannot use is named, not reported as a failed
transcription.

Push to talk used to build the recognizer inside listen(), so a setting that
can never work (an unknown `--stt` vendor, a local Whisper URL that is not
loopback) raised a plain ValueError, fell into the generic handler, and the
app showed "Transcription failed. Try typing." for every recording. The reason
only reached brain.log, and the overlay's whole job is to carry the fix
(public #544).

A URL of http://localhost:8080/v1 is the common case: "localhost" is the
natural thing to type, and loopback here means the literal 127.0.0.0/8 or ::1
(a name could be pointed elsewhere in /etc/hosts), so the brain refuses it.
"""

import asyncio

import pytest

from freefall.audio.stt import LocalURLError, loopback_url, make_stt
from freefall.config import Config
from freefall.server import session as session_mod
from freefall.server.session import HEADER, OVERLAY_CHARS, Session

VOICED = b"\x00\x10\x00\xf0" * 8000  # speech-like PCM16 at 24 kHz, not silence


class WS:
    """Records what the brain sends; no socket."""

    def __init__(self):
        self.events = []

    async def send(self, raw):
        import json

        self.events.append(json.loads(raw))

    def errors(self):
        return [e["data"] for e in self.events if e["type"] == "error"]


async def record_and_release(s: Session) -> None:
    """PCM chunks then input.audio.end, through the session's own receive()."""
    await s.receive(HEADER.pack(2, 0.1, 1) + VOICED)
    await s.receive('{"type": "input.audio.end", "data": {}}')


def session_with(monkeypatch, **cfg):
    ws = WS()
    s = Session(Config(provider="fake", decider="fake", **cfg), ws)
    return s, ws


def listen_once(monkeypatch, cfg, pcm=VOICED):
    """Run listen() once and return (the one error event, session)."""

    async def run():
        s = Session(cfg)
        s.emit = _collector(s)
        await s.listen(pcm)
        return s

    return asyncio.run(run())


def _collector(s: Session):
    events = []

    async def emit(kind, **data):
        events.append((kind, data))

    s.sent_events = events
    return emit


# ---------------------------------------------------------------- the setting is named
@pytest.mark.parametrize(
    "url",
    [
        "http://localhost:8080/v1",  # a name: refused even though it resolves to loopback
        "http://192.168.1.9:8080/v1",  # another host on the network
        "https://user:pw@127.0.0.1:8080/v1",  # credentials in the URL
        "ftp://127.0.0.1:8080/v1",  # not http(s)
    ],
    ids=["localhost", "lan-host", "userinfo", "scheme"],
)
def test_a_local_speech_url_that_is_not_loopback_is_named(url):
    with pytest.raises(LocalURLError) as refused:
        loopback_url(url)
    s = listen_once(None, Config(stt="whisper-local", base_urls={"whisper-local": url}))
    assert s.sent_events == [("error", {"code": "audio", "message": "Local speech URL must be 127.0.0.1."})]
    # The whole reason is kept, unchanged, for brain.log.
    assert s.last_error == str(refused.value)


def test_an_unknown_speech_vendor_is_named():
    s = listen_once(None, Config(stt="opnai:whisper-1"))
    assert s.sent_events == [("error", {"code": "audio", "message": "Speech setting invalid. See Settings."})]
    assert "unknown STT" in s.last_error and "opnai:whisper-1" in s.last_error


def test_every_setting_message_fits_the_overlay():
    # app/Sources/FreefallCore/CompanionNotice.swift truncates past this; the
    # longer reason belongs in brain.log, not in the overlay.
    assert OVERLAY_CHARS == 40
    for line in (session_mod.LOCAL_URL_SHORT, session_mod.SETTING_SHORT):
        assert len(line) <= OVERLAY_CHARS, line


def test_the_setting_is_not_rebuilt_for_every_recording(monkeypatch):
    """A setting that cannot work is refused once, not once per recording."""
    built = []
    real = make_stt

    def counting(spec, cfg):
        built.append(spec)
        return real(spec, cfg)

    monkeypatch.setattr(session_mod, "make_stt", counting)
    s, ws = session_with(
        monkeypatch, stt="whisper-local", stt_early="on", base_urls={"whisper-local": "http://localhost:8080/v1"}
    )

    async def run():
        # Several chunks, then a release; then a second recording.
        for _ in range(4):
            s.media(HEADER.pack(2, 0.1, 1) + VOICED)
        await record_and_release(s)
        await s.transcription  # the first recording is reported before the next
        for _ in range(4):
            s.media(HEADER.pack(2, 0.1, 1) + VOICED)
        await s.receive('{"type": "input.audio.end", "data": {}}')
        await s.transcription
        await s.close()

    asyncio.run(run())
    assert built == ["whisper-local"], built  # built once, refused once
    assert [e["message"] for e in ws.errors()] == ["Local speech URL must be 127.0.0.1."] * 2


def test_a_broken_setting_starts_no_task_and_keeps_no_audio(monkeypatch):
    s, ws = session_with(monkeypatch, stt="opnai:whisper-1", stt_early="on")

    async def run():
        await record_and_release(s)
        await s.transcription
        assert s.audio == b""  # nothing left for the next utterance
        assert s.tasks.list() == []  # no task from a recording nobody transcribed
        await s.close()

    asyncio.run(run())
    assert [e["message"] for e in ws.errors()] == ["Speech setting invalid. See Settings."]
    assert "unknown STT" in s.last_error


def test_a_working_setting_still_transcribes(monkeypatch):
    """The refusal is only for settings that cannot work."""

    class STT:
        name = "fake:working"

        async def transcribe(self, pcm, rate):
            return "open the browser"

    monkeypatch.setattr(session_mod, "make_stt", lambda *_a, **_k: STT())
    s, ws = session_with(monkeypatch, stt="fake:working")

    async def run():
        await record_and_release(s)
        await s.transcription
        assert not getattr(s, "speech_error", None)
        await s.close()

    asyncio.run(run())
    assert ws.errors() == []


def test_the_cli_keeps_the_precise_reason():
    """make_stt itself is unchanged: the CLI prints its whole message."""
    cfg = Config(stt="whisper-local", base_urls={"whisper-local": "http://localhost:8080/v1"})
    with pytest.raises(LocalURLError, match="must listen on 127.0.0.1"):
        make_stt(cfg.stt, cfg)
    with pytest.raises(ValueError, match="unknown STT"):
        make_stt("opnai:whisper-1", Config())
