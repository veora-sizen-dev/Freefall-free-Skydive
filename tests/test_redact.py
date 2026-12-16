"""Provider failures that echo a credential never show it.

Every key here is synthetic. Bodies mimic gateways that echo the request back:
JSON messages, plain-text bodies, query strings and auth headers.
"""

import asyncio
import json

import httpx
import pytest

from freefall.config import Config
from freefall.providers import _http, get_provider
from freefall.providers.base import Message, ProviderError
from freefall.redact import MARK, redact
from freefall.types import Frame

OR_KEY = "sk-or-v1-" + "0a" * 16  # synthetic keys, built at runtime
ODD_KEY = "zz9plural-z-alpha-synthetic-777"  # no known shape: only caught as a configured value
GOOGLE_KEY = "AIza" + "S" * 35


@pytest.fixture
def keys(monkeypatch):
    for name in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("OPENROUTER_API_KEY", OR_KEY)
    monkeypatch.setenv("OPENAI_COMPATIBLE_API_KEY", ODD_KEY)


@pytest.fixture
def mock(monkeypatch):
    def install(handler):
        c = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        monkeypatch.setattr(_http, "client", lambda base_url="": c)

    return install


def fail_with(provider):
    async def go():
        return [c async for c in provider.stream([Message("user", "hi")], images=(Frame(b"j", 4, 2, 0.0),))]

    with pytest.raises(ProviderError) as e:
        asyncio.run(go())
    return str(e.value)


def test_json_message_echoing_the_key_is_scrubbed(keys, mock):
    body = {"error": {"message": f"Invalid API key: {OR_KEY}", "code": 401}, "user_id": "u_123"}
    mock(lambda r: httpx.Response(401, json=body))
    msg = fail_with(get_provider("openrouter:x/y", Config()))
    assert OR_KEY not in msg and "sk-or" not in msg and "u_123" not in msg
    assert "HTTP 401" in msg and "Invalid API key" in msg and MARK in msg


def test_plain_text_body_echoing_headers_and_query_is_scrubbed(keys, mock):
    body = (
        f"502 Bad Gateway\nGET /v1/chat?key={GOOGLE_KEY}&alt=sse\n"
        f"Authorization: Bearer {OR_KEY}\nx-api-key: {ODD_KEY}\n"
    )
    mock(lambda r: httpx.Response(502, content=body.encode(), headers={"content-type": "text/plain"}))
    msg = fail_with(get_provider("openrouter:x/y", Config()))
    for secret in (OR_KEY, ODD_KEY, GOOGLE_KEY):
        assert secret not in msg
    assert "HTTP 502" in msg and "502 Bad Gateway" in msg and "alt=sse" in msg
    assert "Bearer [redacted]" in msg and "key=[redacted]" in msg


def test_configured_value_without_a_known_shape_is_scrubbed(keys, mock):
    mock(lambda r: httpx.Response(400, json={"error": {"message": f"bad token {ODD_KEY}", "type": "auth_error"}}))
    msg = fail_with(get_provider("openrouter:x/y", Config()))
    assert ODD_KEY not in msg and "bad token" in msg


def test_key_at_the_cut_off_is_not_left_half_visible(keys):
    body = json.dumps({"error": {"message": "x" * 380 + OR_KEY}}).encode()
    text = _http._safe_error_text(body)
    assert len(text) <= 400 and "sk-or" not in text and OR_KEY[:12] not in text


def test_stream_error_event_is_scrubbed(keys, mock):
    events = f"data: {json.dumps({'error': {'message': 'upstream said ' + OR_KEY}})}\n\n"
    mock(lambda r: httpx.Response(200, content=events.encode(), headers={"content-type": "text/event-stream"}))
    msg = fail_with(get_provider("openrouter:x/y", Config()))
    assert OR_KEY not in msg and "upstream said" in msg


def test_error_codes_survive(keys):
    assert (
        _http._safe_error_text(json.dumps({"error": {"message": "quota", "code": "rate_limited"}}).encode())
        == "quota (rate_limited)"
    )
    assert (
        _http._safe_error_text(b'[{"error": {"message": "model not found", "status": "NOT_FOUND"}}]')
        == "model not found (NOT_FOUND)"
    )


def test_redact_shapes_and_custom_key_env(monkeypatch):
    monkeypatch.setenv("MY_CLAUDE", "plain-value-without-shape-42")
    cfg = Config()
    cfg.set_key_env("anthropic", "MY_CLAUDE")  # --key-env anthropic=MY_CLAUDE
    body = {"api_key": "ab" * 6, "note": "plain-value-without-shape-42 " + "sk-ant-api03-" + "a" * 8}
    out = redact(json.dumps(body))
    assert "ab" * 6 not in out and "plain-value-without-shape-42" not in out and "sk-ant" not in out
    assert '"note"' in out
    # ordinary words and short values stay
    assert redact("model not found (404), retry later") == "model not found (404), retry later"
    assert redact("Bearer") == "Bearer"


def test_provider_error_scrubs_its_own_message(keys):
    assert OR_KEY not in str(ProviderError(f"boom {OR_KEY}"))


@pytest.mark.parametrize("scheme", ["ApiKey", "Token", "OAuth", "Digest"])
def test_authorization_other_schemes_scrub_the_token_not_the_scheme(scheme):
    # Compat gateways echo headers back with schemes other than Bearer/Basic.
    # The scrubber must not eat the scheme word and leave the token plain.
    token = "abcdef" + "1234567890" + "secret"  # synthetic, built at runtime
    out = redact(f"upstream said Authorization: {scheme} {token} (401)")
    assert token not in out
    assert f"{scheme} {MARK}" in out


def test_jwt_is_scrubbed():
    # Synthetic three-segment shape, assembled at runtime (like the keys above)
    # so no literal token-shaped string sits in the source for secret scanners.
    jwt = ".".join(
        [
            "eyJ" + "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
            "eyJ" + "zdWIiOiJ0ZXN0LXN1YmplY3QifQ",
            "dGVzdHNpZ25hdHVyZWR1bW15",
        ]
    )
    out = redact(f"token rejected: {jwt} retry later")
    assert jwt not in out
    assert "token rejected:" in out and "retry later" in out


def test_longest_extra_secret_wins_over_its_prefix():
    long = "secret" + "1234567890"  # synthetic, built at runtime
    out = redact(f"a {long} b", extra=[long[:9], long])
    assert long not in out
    assert "4567890" not in out
    assert out == f"a {MARK} b"


@pytest.mark.parametrize("scheme", ["CustomScheme", "Foo", "x"])
def test_unknown_authorization_scheme_never_leaves_its_token(scheme):
    # A scheme the scrubber does not know cannot be told apart from the token,
    # so nothing of the value may survive (a long scheme used to be eaten
    # itself, leaving the token plain).
    token = "abcdef" + "1234567890" + "secret"  # synthetic, built at runtime
    out = redact(f"upstream said Authorization: {scheme} {token} (401)")
    assert token not in out
    assert MARK in out


FAKE_PASS = "-".join(["synthetic", "proxy", "pass"])  # built at runtime, not a literal credential


@pytest.mark.parametrize(
    "text, kept",
    [
        (f"InvalidProxy: socks5h://user:ab/{FAKE_PASS}@127.0.0.1:9", "socks5h://[redacted]@127.0.0.1:9"),
        (
            f"cannot connect to http://u:p@ss/{FAKE_PASS}@proxy.example:3128 now",
            "http://[redacted]@proxy.example:3128 now",
        ),
        ("https://api.example/v1/models is fine", "https://api.example/v1/models is fine"),
    ],
)
def test_url_credentials_are_scrubbed_whatever_the_password_holds(text, kept):
    out = redact(text)
    assert kept in out and FAKE_PASS not in out


def test_proxy_passwords_in_use_are_scrubbed_anywhere(monkeypatch):
    # A password from the proxy setting is hidden even outside a URL, raw or
    # percent-decoded; nothing needs to pass it in as extra.
    # Built at runtime from parts, so no literal looks like a credential.
    head, tail = "synthetic", "proxy-pass"
    raw, encoded = f"{head}/{tail}", f"{head}%2F{tail}"
    monkeypatch.setenv("SOCKS_PROXY", "socks5://user:" + encoded + "@127.0.0.1:9")
    out = redact(f"auth failed: {raw} and {encoded}")
    assert tail not in out and out.count(MARK) == 2


@pytest.mark.parametrize("unit", ["http://a/", "://", "a@", "http://u:p@h/"])
def test_redact_stays_fast_on_long_text_without_spaces(unit):
    # A provider can return a huge error body; the URL scrub must stay linear.
    import time

    text = unit * (200_000 // len(unit))
    start = time.perf_counter()
    out = redact(text)
    assert time.perf_counter() - start < 0.2
    assert len(out) <= len(text)


def test_redact_scans_only_the_first_64_kb():
    from freefall.redact import MAX_SCAN

    out = redact("x" * MAX_SCAN + "tail")
    assert len(out) == MAX_SCAN and "tail" not in out


# Token-shaped fixtures are assembled at runtime, as OR_KEY and GOOGLE_KEY above
# are: the file then holds no string a secret scanner reads as a live credential,
# and the shapes the patterns match are unchanged.
JWT = ".".join(("eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "abcdefghij"))
SK_KEYS = "sk-" + "or-v1-0123456789abcdef and " + "sk-ant-api03-xyz12345"
SLACK = "xox" + "b-1234567890-abcdefghij"
VERCEL = "vck" + "_0123456789abcdefghij"

SKIP_CASES = [
    "Authorization: Bearer abcdef1234567890 ok",
    "authorization: Token xyz1234567890",
    "authorization: unlisted-scheme-value-here",
    "see https://user:pass@host/x?key=abc123&token=zzz",
    '{"api_key": "abc123456789", "x-api-key": "zzz111222"}',
    "AccountKey=abc/def+ghi== Signature=deadbeefcafe",
    SK_KEYS,
    "slack " + SLACK,
    "vercel " + VERCEL,
    "google AIza" + "S" * 35,
    "jwt " + JWT,
    "plain words with no secrets at all, just an error: 400 bad request",
    "KEY=value and keyboard and tokenizer",
    "",
]


@pytest.mark.parametrize("text", SKIP_CASES)
def test_a_pattern_skipped_for_a_missing_literal_would_not_have_matched(text, monkeypatch):
    """Each pass is skipped when its own literal is absent. With every pass
    forced to run, the result must be the same, so the skip cannot hide a
    secret."""
    from freefall import redact as module

    guarded = module.redact(text)
    monkeypatch.setattr(module, "_PATTERNS", [(pattern, repl, ("",)) for pattern, repl, _ in module._PATTERNS])
    assert module.redact(text) == guarded


def test_error_text_scans_only_the_window_it_keeps(monkeypatch):
    """A provider can return a megabyte; error_text keeps 300 characters, so it
    must not scrub the whole body first."""
    from freefall import redact as module

    seen = []
    real = module.redact

    def counting(text, *args, **kwargs):
        seen.append(len(text))
        return real(text, *args, **kwargs)

    monkeypatch.setattr(module, "redact", counting)
    out = module.error_text(RuntimeError("boom " + "x" * 1_000_000), limit=300)
    assert seen == [module.scan_for(300)]
    assert out.startswith("RuntimeError: boom")


def test_safe_error_text_scans_only_the_window_it_keeps(monkeypatch):
    seen = []
    real = _http.redact_provider_text

    def counting(text, *args, **kwargs):
        seen.append(len(text))
        return real(text, *args, **kwargs)

    monkeypatch.setattr(_http, "redact_provider_text", counting)
    body = b'{"error": {"message": "' + b"x" * 500_000 + b'"}}'
    out = _http._safe_error_text(body, limit=200)
    assert seen == [_http.scan_for(200)]
    assert len(out) <= 200


def test_a_key_at_the_start_of_a_huge_body_is_still_scrubbed():
    body = json.dumps({"error": {"message": "bad key " + OR_KEY + " " + "x" * 500_000}}).encode()
    out = _http._safe_error_text(body, limit=400)
    assert OR_KEY not in out and MARK in out


def test_mark_holds_no_literal_a_pattern_needs():
    """The skip is sound because a pass can only insert MARK or keep a prefix
    of the text it matched: neither can create a literal another pass needs."""
    from freefall import redact as module

    literals = {word for _, _, needs in module._PATTERNS for word in needs}
    assert literals
    assert not any(word in module.MARK.lower() for word in literals)


@pytest.mark.parametrize(
    "token",
    [
        "sk-" + "abcdefgh12345678",
        SLACK,
        VERCEL,
        "AIza" + "S" * 35,
        JWT,
    ],
)
def test_a_pass_that_rewrites_earlier_text_does_not_hide_a_later_token(token):
    """An early pass shortens the text before a later pass runs. The later
    pass must still scrub its token, and must not be skipped because an
    earlier replacement removed a literal (the skip test reads the text as it
    arrived, which only ever holds more literals, never fewer)."""
    out = redact("Bearer abcdef12345678 and then " + token + " at the end")
    assert token not in out and MARK in out


def test_text_past_the_scan_window_cannot_reach_the_kept_text():
    """error_text scans scan_for(limit) characters, so anything far into a huge
    body is never read; what matters is that it cannot appear in the kept
    text."""
    from freefall.redact import error_text, scan_for

    far = "-----BEGIN RSA PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\n"
    out = error_text(RuntimeError("boom " + "x" * 50_000 + "\n" + far), limit=300)
    assert out == "RuntimeError: boom " + "x" * (300 - len("RuntimeError: boom "))
    assert scan_for(300) < 50_000
