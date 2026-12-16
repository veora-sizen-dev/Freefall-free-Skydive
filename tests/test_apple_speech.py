"""Apple's on-device speech-to-text (`stt = "apple"`), offline: a fake helper
stands in for freefall-apple-speech, so no recognizer, microphone or network
is used."""

import asyncio
import json
import os
import stat
import sys
import textwrap
import time
from pathlib import Path

import pytest

from freefall import cli
from freefall.audio import apple_speech
from freefall.audio.apple_speech import AppleTranscription
from freefall.audio.local_speech import LocalSpeechError
from freefall.audio.stt import make_stt, missing_key, voice_stays_local
from freefall.cli import _key_vendor, main, voice_check
from freefall.config import Config

OVERLAY_CHARS = 40
PCM = b"\x01\x00\xff\xff" * 4000  # 0.33 s at 24 kHz


def fake_helper(tmp_path: Path, *, code: int = 0, out: str = "", err: str = "", sleep: float = 0) -> Path:
    """An executable that records its arguments and stdin, then answers like
    the real helper: `out` on stdout, `err` on stderr, exit `code`."""
    path = tmp_path / "freefall-apple-speech"
    record = tmp_path / "calls.jsonl"
    path.write_text(
        f"#!{sys.executable}\n"
        + textwrap.dedent(
            f"""
            import json, os, sys, time
            data = sys.stdin.buffer.read() if sys.argv[1] == "transcribe" else b""
            with open({str(record)!r}, "a") as f:
                f.write(json.dumps({{"args": sys.argv[1:], "stdin": data.hex(), "pid": os.getpid()}}) + "\\n")
            time.sleep({sleep})
            sys.stdout.write({out!r})
            sys.stderr.write({err!r})
            sys.exit({code})
            """
        )
    )
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def gone(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


def calls(tmp_path: Path) -> list[dict]:
    record = tmp_path / "calls.jsonl"
    return [json.loads(line) for line in record.read_text().splitlines()] if record.exists() else []


@pytest.fixture
def mac26(monkeypatch):
    monkeypatch.setattr(apple_speech, "macos_major", lambda release=None: 26)


@pytest.fixture
def helper(tmp_path, monkeypatch, mac26):
    """Install a fake helper; returns a function to change how it answers."""

    def use(**kw) -> Path:
        path = fake_helper(tmp_path, **kw)
        monkeypatch.setattr(apple_speech, "helper_candidates", lambda: [path])
        return path

    use(out="Öffne Safari\n")
    return use


def test_spec_makes_the_apple_backend_with_no_key_and_keeps_voice_local():
    cfg = Config(stt="apple", stt_language="de")
    stt = make_stt(cfg.stt, cfg)
    assert isinstance(stt, AppleTranscription)
    assert stt.name == "apple" and stt.language == "de"
    assert not missing_key(stt) and _key_vendor("apple") is None
    assert voice_stays_local(cfg)
    assert make_stt("apple", Config(stt="apple", stt_language="auto")).language == ""


def test_transcribe_pipes_the_pcm_unchanged_and_returns_the_text(helper, tmp_path):
    text = asyncio.run(AppleTranscription("de").transcribe(PCM, 24000))
    assert text == "Öffne Safari"
    (call,) = calls(tmp_path)
    assert call["args"] == ["transcribe", "--locale", "de", "--rate", "24000"]
    assert bytes.fromhex(call["stdin"]) == PCM
    # Only the fake's own record is on disk: the audio is never written out.
    assert sorted(p.name for p in tmp_path.iterdir()) == ["calls.jsonl", "freefall-apple-speech"]


def test_no_language_lets_the_helper_use_the_macs_languages(helper, tmp_path):
    asyncio.run(AppleTranscription("").transcribe(PCM, 16000))
    assert calls(tmp_path)[0]["args"] == ["transcribe", "--rate", "16000"]


def test_empty_audio_does_not_run_the_helper(helper, tmp_path):
    assert asyncio.run(AppleTranscription("de").transcribe(b"", 16000)) == ""
    assert calls(tmp_path) == []


@pytest.mark.parametrize(
    ("code", "short"),
    [
        (5, "Apple speech language not downloaded."),
        (4, "Apple speech lacks this language."),
        (3, "Apple speech is not available here."),
        (1, "Apple speech failed. Try typing."),
    ],
)
def test_helper_failures_fit_the_overlay_and_keep_the_reason(helper, code, short):
    helper(code=code, err="Apple speech for de-DE is not downloaded.\n")
    with pytest.raises(LocalSpeechError) as info:
        asyncio.run(AppleTranscription("de").transcribe(PCM, 16000))
    assert str(info.value) == short and len(short) <= OVERLAY_CHARS
    assert info.value.detail.startswith("Apple speech for de-DE is not downloaded.")
    if code == 5:
        assert info.value.detail.endswith("Run: freefall speech-model install apple --stt-language de")


def test_a_helper_that_hangs_is_stopped(helper, tmp_path):
    helper(sleep=30)
    t0 = time.monotonic()
    with pytest.raises(LocalSpeechError) as info:
        asyncio.run(AppleTranscription("de", timeout_s=0.5).transcribe(PCM, 16000))
    assert time.monotonic() - t0 < 10  # killed, not waited for
    assert str(info.value) == "Apple speech timed out."
    assert gone(calls(tmp_path)[0]["pid"])


def test_cancelling_an_utterance_stops_the_helper(helper, tmp_path):
    helper(sleep=30)

    async def run():
        task = asyncio.create_task(AppleTranscription("de").transcribe(PCM, 16000))
        while not calls(tmp_path):
            await asyncio.sleep(0.02)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    t0 = time.monotonic()
    asyncio.run(run())
    assert time.monotonic() - t0 < 10  # killed, not waited for
    assert gone(calls(tmp_path)[0]["pid"])


def test_older_macos_is_refused_before_anything_runs(tmp_path, monkeypatch):
    path = fake_helper(tmp_path, out="x")
    monkeypatch.setattr(apple_speech, "helper_candidates", lambda: [path])
    monkeypatch.setattr(apple_speech, "macos_major", lambda release=None: 15)
    with pytest.raises(LocalSpeechError) as info:
        asyncio.run(AppleTranscription("de").transcribe(PCM, 16000))
    assert str(info.value) == "Apple speech needs macOS 26."
    assert "macOS 15" in info.value.detail
    assert calls(tmp_path) == []


def test_a_missing_helper_says_how_to_build_it(tmp_path, monkeypatch, mac26):
    monkeypatch.setattr(apple_speech, "helper_candidates", lambda: [tmp_path / "nope"])
    with pytest.raises(LocalSpeechError) as info:
        asyncio.run(AppleTranscription("de").transcribe(PCM, 16000))
    assert str(info.value) == "Apple speech helper missing."
    assert "make app" in info.value.detail


def test_macos_major():
    assert apple_speech.macos_major("26.1") == 26
    assert apple_speech.macos_major("15.7.2") == 15
    assert apple_speech.macos_major("") == 0


def test_the_helper_is_found_in_the_app_that_bundles_this_brain(tmp_path, monkeypatch):
    prefix = tmp_path / "Freefall.app" / "Contents" / "Resources" / "brain" / "python"
    prefix.mkdir(parents=True)
    monkeypatch.setattr(sys, "prefix", str(prefix))
    found = apple_speech.helper_candidates()
    assert found[0] == (tmp_path / "Freefall.app" / "Contents" / "MacOS" / "freefall-apple-speech").resolve()
    # Then this checkout's Swift build, never a program named in a setting.
    assert [p.parent.name for p in found[1:]] == ["release", "debug"]
    assert all(p.parent.parent.name == ".build" for p in found[1:])


def test_status_reports_the_locale_and_what_to_do(helper, tmp_path):
    helper(out="de-DE installed\n")
    assert apple_speech.status("de") == ("de-DE", None)
    assert calls(tmp_path)[-1]["args"] == ["status", "--locale", "de"]
    helper(out="fr-FR missing\n")
    assert apple_speech.status("fr") == (
        "fr-FR",
        "Apple speech for fr-FR is not downloaded. Run: freefall speech-model install apple --stt-language fr",
    )
    helper(code=4, err="Apple speech does not support xx.\n")
    assert apple_speech.status("xx") == ("", "Apple speech does not support xx.")


def test_doctor_shows_whether_apple_speech_is_ready(helper):
    helper(out="de-DE installed\n")
    line, fix = voice_check(Config(stt="apple", stt_language="de"))
    assert line == "apple (de-DE), audio stays on this Mac: ready, language German" and fix is None
    helper(out="de-DE missing\n")
    line, fix = voice_check(Config(stt="apple", stt_language="de"))
    assert "audio stays on this Mac: not ready" in line
    assert fix == "Apple speech for de-DE is not downloaded. Run: freefall speech-model install apple --stt-language de"


def test_speech_model_install_apple_downloads_through_the_helper(helper, tmp_path, capsys):
    helper(out="de-DE installed\n")
    assert main(["speech-model", "install", "apple", "--stt-language", "de"]) == 0
    assert capsys.readouterr().out.splitlines() == ["ready"]
    assert calls(tmp_path)[-1]["args"] == ["install", "--locale", "de"]
    helper(code=1, err="Apple speech for de-DE did not install.\n")
    assert main(["speech-model", "install", "apple", "--stt-language", "de"]) == 1
    assert capsys.readouterr().out.splitlines() == ["error Apple speech for de-DE did not install."]


def test_speech_model_status_apple_names_the_locale(helper, capsys):
    helper(out="de-DE installed\n")
    assert main(["speech-model", "status", "apple", "--stt-language", "de"]) == 0
    assert capsys.readouterr().out.splitlines() == ["apple de-DE ready"]
    helper(out="de-DE missing\n")
    assert main(["speech-model", "status", "apple", "--stt-language", "de"]) == 0
    captured = capsys.readouterr()
    assert captured.out.splitlines() == ["apple de-DE missing"]
    assert "freefall speech-model install apple --stt-language de" in captured.err


def test_speech_model_remove_apple_is_left_to_macos(helper, tmp_path, capsys):
    assert main(["speech-model", "remove", "apple"]) == 1
    assert capsys.readouterr().out.startswith("error macOS manages")
    assert calls(tmp_path) == []


def test_run_stops_early_when_apple_speech_is_not_ready(helper, tmp_path, capsys):
    helper(out="de-DE missing\n")
    wav = tmp_path / "a.wav"
    wav.write_bytes(b"")
    argv = ["run", "--provider", "fake:demo", "--voice-file", str(wav), "--stt", "apple", "--stt-language", "de"]
    assert main(argv) == 2
    assert "freefall speech-model install apple" in capsys.readouterr().err


def test_serve_notes_name_apple_speech(helper):
    notes = cli.serve_notes(Config(provider="fake:demo", decider="local", stt="apple"))
    assert "speech-to-text apple runs on this Mac (Apple's recognizer)" in notes


def test_helper_exit_codes_match_the_swift_source():
    src = Path(__file__).resolve().parents[1] / "app/Sources/FreefallAppleSpeech/AppleSpeech.swift"
    text = src.read_text()
    assert f"case unavailable = {apple_speech.EXIT_UNAVAILABLE}" in text
    assert f"case unsupportedLanguage = {apple_speech.EXIT_LANGUAGE}" in text
    assert f"case notInstalled = {apple_speech.EXIT_NOT_INSTALLED}" in text
