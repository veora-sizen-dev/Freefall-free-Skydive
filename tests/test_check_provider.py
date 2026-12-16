"""scripts/check_provider.py against a local stand-in: its verdicts and that no key shows."""

import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "check_provider.py"
KEY = "sk-check-0123456789abcdef"


class Model(BaseHTTPRequestHandler):
    blind = False

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        if self.headers.get("authorization") != f"Bearer {KEY}" or "no-such-model" in body["model"]:
            self.send_response(401 if "no-such" not in body["model"] else 404)
            self.end_headers()
            self.wfile.write(f"bad request with {self.headers.get('authorization')}".encode())
            return
        text = json.dumps(body["messages"])
        parts = (
            ["red" if self.blind else "blue"]
            if "colour" in text
            else ["click ", "640 400"]
            if "click X Y" in text
            else [f"{n}," for n in range(1, 41)]
            if "Count" in text
            else ["ready"]
        )
        if "rain" in text:
            time.sleep(0.5)
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for p in parts:
            self.wfile.write(f"data: {json.dumps({'choices': [{'delta': {'content': p}}]})}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")

    def log_message(self, *_):
        pass


def run(spec, env, *args):
    r = subprocess.run(
        [sys.executable, str(SCRIPT), spec, *args],
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
        env=env,
        timeout=60,
    )
    assert KEY not in r.stdout + r.stderr
    return r.returncode, {line[11:53].strip(): line[:11].strip() for line in r.stdout.splitlines()}, r


@pytest.fixture
def env(monkeypatch, tmp_path):
    import os

    keep = {k: v for k, v in os.environ.items() if not k.endswith("_API_KEY")}
    return {**keep, "FREEFALL_DATA_DIR": str(tmp_path)}


def test_no_key_is_blocked_never_passed(env):
    code, rows, r = run("openai:gpt-x", env)
    assert code == 1 and set(rows.values()) == {"BLOCKED"}, r.stdout + r.stderr


@pytest.mark.parametrize("blind", [False, True])
def test_verdicts_follow_the_answers(env, blind):
    server = HTTPServer(("127.0.0.1", 0), type("M", (Model,), {"blind": blind}))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_port}/v1"
        code, rows, r = run("openai-compatible:m", {**env, "OPENAI_COMPATIBLE_API_KEY": KEY}, "--base-url", url)
    finally:
        server.shutdown()
    assert rows["Image understanding"] == ("FAIL" if blind else "PASS"), r.stdout + r.stderr
    assert rows["Authentication, model, text"] == rows["Streaming"] == rows["Command lines"] == "PASS"
    assert rows["Unknown model is reported"] == "PASS" and rows["Rate limits"] == "UNVERIFIED"
    assert code == int(blind), r.stdout
