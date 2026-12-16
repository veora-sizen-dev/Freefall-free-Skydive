"""Try one real AI provider, and say for each ability: PASS, FAIL, BLOCKED or UNVERIFIED.

    python scripts/check_provider.py openai:gpt-6-luna

The key comes from the provider's usual environment variable (for example
OPENAI_API_KEY), or you are asked for it without it being shown. It is never an
argument, never printed and never saved. This sends a few short texts and one
test picture (a blue block), and may cost a few cents. Exit code: 0 only when
nothing failed or was blocked.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import os
import sys
from pathlib import Path

from freefall.commands import parse_line
from freefall.config import DEFAULT_KEY_ENVS, Config, split_spec
from freefall.providers import get_provider
from freefall.redact import redact, remember_env
from freefall.types import Frame, Message

PICTURE = Path(__file__).resolve().parent.parent / "clients/core/fixtures/frame.jpg"
WRONG_KEY = "wrong-key-for-a-test-000000000000"
LOCAL = {"ollama", "lmstudio", "vllm", "openai-compatible"}  # may need no key


async def ask(provider, text: str, *, images=(), limit: float = 60) -> list[str]:
    async with asyncio.timeout(limit):
        return [str(c) async for c in provider.stream([Message("user", text)], images=images, max_tokens=800)]


async def check(spec: str, cfg: Config) -> list[tuple[str, str, str]]:
    vendor, _ = split_spec(spec)
    env = next(iter(cfg.key_envs.get(vendor, [])), None)
    rows: list[tuple[str, str, str]] = []

    async def row(name: str, run) -> bool:
        try:
            ok, note = await run()
            rows.append((name, "PASS" if ok else "FAIL", note))
            return ok
        except TimeoutError:
            rows.append((name, "FAIL", "no answer in time"))
        except Exception as exc:
            rows.append((name, "FAIL", f"{type(exc).__name__}: {redact(str(exc))[:200]}"))
        return False

    async def text():
        out = await ask(get_provider(spec, cfg), "Reply with the single word: ready")
        return "ready" in "".join(out).lower(), f"{len(out)} parts"

    async def stream():
        out = await ask(get_provider(spec, cfg), "Count from 1 to 40, separated by commas.")
        return len(out) > 1 and "40" in "".join(out), f"{len(out)} parts"

    async def image():
        frame = Frame(PICTURE.read_bytes(), 1280, 800, 0.0)
        q = "One coloured block is on a white picture. Reply with its colour, one English word."
        out = "".join(await ask(get_provider(spec, cfg), q, images=[frame]))
        return "blue" in out.lower(), f"answered {redact(out.strip())[:40]!r}, expected blue"

    async def command():
        q = "Reply with exactly one line and nothing else, in this form: click X Y\nUse X 640 and Y 400."
        out = "".join(await ask(get_provider(spec, cfg), q)).strip()
        cmd = parse_line(out, width=1280, height=800)
        return getattr(cmd, "verb", None) == "click", f"wrote {redact(out)[:40]!r}"

    async def wrong_key():
        saved = os.environ.get(env)
        os.environ[env] = WRONG_KEY
        try:
            await ask(get_provider(spec, cfg), "hi")
        except Exception as exc:
            return WRONG_KEY not in str(exc), f"refused: {redact(str(exc))[:100]}"
        finally:
            os.environ.pop(env) if saved is None else os.environ.__setitem__(env, saved)
        return False, "a wrong key was accepted"

    async def wrong_model():
        try:
            await ask(get_provider(f"{vendor}:no-such-model-tiller-check", cfg), "hi")
        except Exception as exc:
            return True, f"refused: {redact(str(exc))[:100]}"
        return False, "an unknown model answered"

    async def cut_off():
        try:
            await ask(get_provider(spec, cfg), "Write 300 words about rain.", limit=0.05)
        except TimeoutError:
            return True, "a request cut off after 50 ms ended cleanly"
        return False, "it was not cut off"

    if not cfg.api_key(vendor) and vendor not in LOCAL:
        names = ("Authentication, model, text", "Streaming", "Image understanding", "Command lines")
        rows += [(n, "BLOCKED", "no key was given") for n in names]
        return rows
    if await row("Authentication, model, text", text):
        await row("Streaming", stream)
        await row("Image understanding", image)
        await row("Command lines", command)
        await row("Timeout handling", cut_off)
        await row("Unknown model is reported", wrong_model)
        if env and vendor not in LOCAL:
            await row("Wrong key is reported, without the key", wrong_key)
        await row("Works again after these errors", text)
    else:
        rows.append(("Everything else", "BLOCKED", "the first request failed"))
    rows.append(("Rate limits", "UNVERIFIED", "not provoked on purpose; a stand-in server covers it in tests"))
    rows.append(("Native tool calling", "NOT USED", "Tiller reads command lines from the text instead"))
    return rows


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("provider", help="VENDOR:MODEL")
    ap.add_argument("--base-url", help="for a server of your own")
    args = ap.parse_args()
    cfg = Config()
    vendor, _ = split_spec(args.provider)
    if args.base_url:
        cfg.base_urls[vendor] = args.base_url
    env = next(iter(DEFAULT_KEY_ENVS.get(vendor, [])), None)
    # Both: on Windows an empty input (NUL) says it is a terminal.
    asks = sys.stdin.isatty() and sys.stdout.isatty()
    if env and vendor not in LOCAL and not cfg.api_key(vendor) and asks:
        key = getpass.getpass(f"{vendor} key (not shown, not saved): ").strip()
        if key:
            os.environ[env] = key
    for name in cfg.key_envs.get(vendor, []):
        remember_env(name)
    rows = asyncio.run(check(args.provider, cfg))
    for name, status, note in rows:
        print(f"{status:<11}{name:<42}{note}")
    return int(any(s in ("FAIL", "BLOCKED") for _, s, _ in rows))


if __name__ == "__main__":
    raise SystemExit(main())
