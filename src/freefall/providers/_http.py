"""Small shared HTTP helpers for adapters (httpx only, no vendor SDKs)."""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator

import httpx

from ..config import _is_loopback
from ..redact import redact_provider_text
from .base import ProviderError, StreamTiming

DEFAULT_TIMEOUT = httpx.Timeout(connect=10.0, read=60.0, write=30.0, pool=10.0)
USER_AGENT = "freefall/0.1"

# base URL -> (event loop, pooled client). An httpx.AsyncClient belongs to
# the loop that first used it (its pool holds loop-owned sockets and locks),
# so a client from a finished loop must never be handed to the next one: the
# CLI runs several asyncio.run() blocks in one process.
_clients: dict[str, tuple[asyncio.AbstractEventLoop, httpx.AsyncClient]] = {}


def _origin(url: str) -> str:
    """Keep local and remote pools separate without caching paths or query strings."""
    target = httpx.URL(url)
    return f"{target.scheme}://{target.netloc.decode('ascii')}"


def client(base_url: str = "") -> httpx.AsyncClient:
    """One pooled client per base URL and event loop so TLS sessions are reused."""
    loop = asyncio.get_running_loop()
    entry = _clients.get(base_url)
    if entry is None or entry[0] is not loop or entry[1].is_closed:
        # Match doctor: a local model should not require NO_PROXY to be reachable.
        c = httpx.AsyncClient(
            timeout=DEFAULT_TIMEOUT,
            headers={"user-agent": USER_AGENT},
            trust_env=not _is_loopback(httpx.URL(base_url).host),
        )
        _clients[base_url] = (loop, c)
    else:
        c = entry[1]
    return c


async def aclose_all() -> None:
    """Close this loop's pooled clients. Clients from another loop cannot be
    closed safely from here; they are dropped and reclaimed by the GC."""
    loop = asyncio.get_running_loop()
    for key in [k for k, (owner, _) in _clients.items() if owner is loop]:
        await _clients.pop(key)[1].aclose()


# A status the same request may pass on: the server asked to slow down, or
# is briefly broken. Every other 4xx is the request itself (a bad key, a model
# that does not exist) and repeating it only wastes the user's time.
RETRYABLE_STATUS = frozenset({408, 409, 425, 429})
# httpx errors a retry cannot fix: the URL or the protocol use is ours to fix.
PERMANENT_TRANSPORT = (httpx.InvalidURL, httpx.UnsupportedProtocol, httpx.LocalProtocolError, httpx.TooManyRedirects)


def _retryable_status(status: int) -> bool:
    return status in RETRYABLE_STATUS or status >= 500


def _transport_error(url: str, exc: httpx.HTTPError, provider: str) -> ProviderError:
    """A refused connection, a timeout, or a connection that died mid-stream,
    as a named error: which host, what happened, and that trying again can
    help."""
    reason = redact_provider_text(f"{type(exc).__name__}: {exc}")[:200]
    return ProviderError(
        f"{httpx.URL(url).host} could not be reached ({reason})",
        provider=provider,
        retryable=not isinstance(exc, PERMANENT_TRANSPORT),
    )


def _safe_error_text(body: bytes, limit: int = 400) -> str:
    """Error message only, with credentials scrubbed. Drops account ids and
    other echoed fields; keeps the error code when the body has one."""
    text = body.decode("utf-8", "replace")
    try:
        data = json.loads(text)
        err = data.get("error", data) if isinstance(data, dict) else data
        if isinstance(err, list) and err and isinstance(err[0], dict):
            err = err[0].get("error", err[0])
        if isinstance(err, dict):
            text = str(err.get("message") or err.get("type") or err.get("status") or err)
            code = err.get("code") or err.get("status")
            if isinstance(code, (str, int)) and str(code) not in text:
                # After the message, not before: "invalid_api_key: Incorrect..."
                # reads to redact() as "api_key: <value>" and loses a word.
                text = f"{text} ({code})"
        else:
            text = str(err)
    except (ValueError, AttributeError):
        pass
    # Scrub before cutting, so a key is never left half-visible at the limit.
    return redact_provider_text(text)[:limit]


async def _sse_data(resp: httpx.Response) -> AsyncIterator[str | None]:
    """Mark event boundaries with None, including a missing final blank line."""
    async for line in resp.aiter_lines():
        if not line:
            yield None
        elif line.startswith("data:"):
            data = line[5:].strip()
            if data == "[DONE]":
                break
            if data:
                yield data
    yield None


async def sse_json(
    url: str,
    *,
    headers: dict[str, str],
    payload: dict[str, Any],
    timing: StreamTiming | None = None,
    base_url: str = "",
    provider: str = "",
) -> AsyncIterator[dict[str, Any]]:
    """POST `payload` and yield each SSE `data:` JSON object as it arrives.

    Every failure leaves here as a `ProviderError` naming `provider` and saying
    whether a retry can help: a refused connection or a timeout that died
    mid-stream is wrapped, and a 429 or a 5xx is retryable while the other 4xx
    are the request itself."""
    c = client(base_url or _origin(url))
    host = httpx.URL(url).host
    try:
        async with c.stream("POST", url, headers=headers, json=payload) as resp:
            if timing:
                timing.mark_headers()
            if resp.status_code >= 400:
                body = await resp.aread()
                raise ProviderError(
                    f"HTTP {resp.status_code} from {host}: {_safe_error_text(body)}",
                    provider=provider,
                    retryable=_retryable_status(resp.status_code),
                )
            pending: list[str] = []
            async for data in _sse_data(resp):
                if data is None:
                    if not pending:
                        continue
                    raw = "\n".join(pending)
                    pending.clear()
                elif pending:
                    pending.append(data)
                    continue
                else:
                    # Some compatible servers omit separators between complete objects.
                    raw = data
                try:
                    event = json.loads(raw)
                except json.JSONDecodeError as exc:
                    # Only an incomplete first line can continue after a newline.
                    if data is not None and exc.pos == len(raw):
                        pending.append(data)
                    continue
                if isinstance(event, dict):
                    yield event
    except httpx.HTTPError as exc:
        raise _transport_error(url, exc, provider) from None


async def post_json(
    url: str,
    *,
    headers: dict[str, str],
    payload: dict[str, Any],
    base_url: str = "",
    timeout: float | None = None,
    provider: str = "",
) -> dict[str, Any]:
    c = client(base_url or _origin(url))
    try:
        resp = await c.post(url, headers=headers, json=payload, timeout=timeout or DEFAULT_TIMEOUT)
    except httpx.HTTPError as exc:
        raise _transport_error(url, exc, provider) from None
    if resp.status_code >= 400:
        raise ProviderError(
            f"HTTP {resp.status_code} from {httpx.URL(url).host}: {_safe_error_text(resp.content)}",
            provider=provider,
            retryable=_retryable_status(resp.status_code),
        )
    try:
        return resp.json()
    except ValueError:
        # The answer is not JSON: repeating the same request will not fix it.
        raise ProviderError(
            f"{httpx.URL(url).host} answered with something that is not JSON",
            provider=provider,
            retryable=False,
        ) from None
