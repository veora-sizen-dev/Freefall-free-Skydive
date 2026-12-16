"""Speech-to-text with Apple's on-device recognizer (SpeechAnalyzer and
SpeechTranscriber, macOS 26 or later). Spec: `apple`.

The brain runs the small Swift helper `freefall-apple-speech`
(app/Sources/FreefallAppleSpeech) once per utterance. The audio goes to its
stdin, the text comes back on stdout: nothing is written to disk and nothing
leaves the Mac. The language model belongs to macOS. It is downloaded once
from Apple with `freefall speech-model install apple`; transcribing never
starts a download.

The helper is looked up next to the app (Freefall.app/Contents/MacOS, for the
brain the app bundles) and in this checkout's Swift build folder (source
installs: `make app` builds it). No setting can point the audio at another
program.
"""

from __future__ import annotations

import asyncio
import contextlib
import platform
import subprocess
import sys
import time
from pathlib import Path

from ..config import split_spec
from .local_speech import LocalSpeechError

VENDOR = "apple"
HELPER = "freefall-apple-speech"
MIN_MACOS = 26
TIMEOUT_S = 30.0  # one utterance; the helper answers in well under a second
STATUS_TIMEOUT_S = 15.0
INSTALL_TIMEOUT_S = 30 * 60.0

# The helper's exit codes (Exit in app/Sources/FreefallAppleSpeech).
EXIT_UNAVAILABLE = 3
EXIT_LANGUAGE = 4
EXIT_NOT_INSTALLED = 5

BUILD = f"swift build -c release --package-path app --product {HELPER}"


def install_command(language: str = "") -> str:
    tag = locale_tag(language)
    return "freefall speech-model install apple" + (f" --stt-language {tag}" if tag else "")


def is_apple(spec: str) -> bool:
    return split_spec(spec)[0] == VENDOR


def macos_major(release: str | None = None) -> int:
    """26 for "26.1", 0 when unknown or not macOS."""
    if release is None:
        if sys.platform != "darwin":
            return 0
        release = platform.mac_ver()[0]
    try:
        return int(release.split(".")[0])
    except ValueError:
        return 0


def locale_tag(language: str | None) -> str:
    """The language for the helper ("" = the Mac's preferred languages). The
    helper turns a bare code such as "de" into the Mac's region ("de-DE" on a
    Mac set to Germany), else the language's usual one."""
    tag = (language or "").strip().replace("_", "-")
    return "" if tag.lower() in {"auto", "detect"} else tag


def helper_candidates() -> list[Path]:
    """Where the helper may be, in order: Contents/MacOS of the app whose
    bundled Python runs this brain, then this checkout's Swift build."""
    out = []
    for parent in Path(sys.prefix).resolve().parents:
        if parent.name == "Contents" and parent.parent.suffix == ".app":
            out.append(parent / "MacOS" / HELPER)
            break
    root = Path(__file__).resolve().parents[3]
    out += [root / "app" / ".build" / config / HELPER for config in ("release", "debug")]
    return out


def find_helper() -> Path | None:
    return next((p for p in helper_candidates() if p.is_file()), None)


def unavailable() -> str | None:
    """Why the helper cannot run on this Mac at all, or None."""
    if (major := macos_major()) < MIN_MACOS:
        here = f"macOS {major}" if major else sys.platform
        return f"Apple speech needs macOS {MIN_MACOS} or later; this is {here}. Pick another speech model."
    if find_helper() is None:
        return f"The Apple speech helper ({HELPER}) is not built. In the Freefall folder run: make app (or {BUILD})"
    return None


def _helper_args(action: str, language: str) -> list[str]:
    helper = find_helper()
    assert helper is not None  # unavailable() was checked first
    tag = locale_tag(language)
    return [str(helper), action] + (["--locale", tag] if tag else [])


def status(language: str = "") -> tuple[str, str | None]:
    """(locale the helper picked, or "", why it cannot transcribe or None).
    Runs the helper's `status`; sends no audio and downloads nothing."""
    if why := unavailable():
        return "", why
    try:
        r = subprocess.run(
            _helper_args("status", language), capture_output=True, text=True, timeout=STATUS_TIMEOUT_S, check=False
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return "", f"The Apple speech helper did not answer ({type(exc).__name__})."
    if r.returncode != 0:
        return "", (r.stderr.strip() or f"The Apple speech helper failed (exit {r.returncode}).")
    locale, _, state = r.stdout.strip().partition(" ")
    if state != "installed":
        return locale, f"Apple speech for {locale} is not downloaded. Run: {install_command(language)}"
    return locale, None


def install(language: str = "") -> str:
    """Download the language from Apple (macOS does it; the helper waits).
    Returns the locale; LocalSpeechError with the reason otherwise."""
    if why := unavailable():
        raise LocalSpeechError(why)
    try:
        r = subprocess.run(
            _helper_args("install", language), capture_output=True, text=True, timeout=INSTALL_TIMEOUT_S, check=False
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise LocalSpeechError(f"The Apple speech download did not finish ({type(exc).__name__}).") from exc
    if r.returncode != 0:
        raise LocalSpeechError(r.stderr.strip() or f"The Apple speech download failed (exit {r.returncode}).")
    return r.stdout.strip().partition(" ")[0]


# Short lines for the app's 40-character overlay; the detail goes to brain.log.
SHORT = {
    EXIT_UNAVAILABLE: "Apple speech is not available here.",
    EXIT_LANGUAGE: "Apple speech lacks this language.",
    EXIT_NOT_INSTALLED: "Apple speech language not downloaded.",
}


class AppleTranscription:
    """Transcribes with the helper. The PCM goes to its stdin as it is (16-bit
    mono at the client's rate); the helper converts it for the recognizer."""

    def __init__(self, language: str = "", timeout_s: float = TIMEOUT_S):
        self.name = VENDOR
        self.language = locale_tag(language)
        self.timeout_s = timeout_s
        self.last_ms = 0.0

    @property
    def key_missing(self) -> bool:
        return False

    async def transcribe(self, pcm: bytes, rate: int) -> str:
        if len(pcm) < 2:
            return ""
        if why := unavailable():
            short = "Apple speech needs macOS 26." if macos_major() < MIN_MACOS else "Apple speech helper missing."
            raise LocalSpeechError(short, why)
        t0 = time.perf_counter()
        args = _helper_args("transcribe", self.language) + ["--rate", str(int(rate))]
        proc = await asyncio.create_subprocess_exec(
            *args, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        try:
            async with asyncio.timeout(self.timeout_s):
                out, err = await proc.communicate(pcm)
        except TimeoutError:
            raise LocalSpeechError(
                "Apple speech timed out.", f"Apple speech gave no answer in {self.timeout_s:.0f} s."
            ) from None
        finally:
            # Early transcription cancels an utterance when the speaker goes on.
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
        self.last_ms = (time.perf_counter() - t0) * 1000
        if (code := proc.returncode or 0) != 0:
            detail = err.decode("utf-8", "replace").strip()[:300] or f"exit {code}"
            if code == EXIT_NOT_INSTALLED:
                detail += f" Run: {install_command(self.language)}"
            raise LocalSpeechError(SHORT.get(code, "Apple speech failed. Try typing."), detail)
        return out.decode("utf-8", "replace").strip()
