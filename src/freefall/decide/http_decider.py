"""Generic loopback typed-decision server (`http[:<model>]`, #1461).

Talks the Jev System One wire (POST /v1/systemone) to a server the user runs
on this Mac — Laya's `laya-serve` is the motivating example, but any server
answering predicate/choice/score questions in that shape works. Loopback
only: a non-loopback base URL is refused before any connection (the same
rule as `whisper-local`). Text only, like `nemotron`: frames are never sent,
so a screenshot-only question fails and the safety gate keeps its offline
floor. A malformed reply raises MalformedDecision (fail closed: the gate
asks); an unreachable server is a failed decider like any other backend.
No key is sent or read, and errors never echo the reply body or the URL.

`noul` note: Laya's Jev-shaped answers carry `{"type": "noul", "noul": p}`
where p is P(true) (semantic option order [false, true]) — exactly what
`jev.systemone_answers` already maps to Freefall's predicate probability.
"""

from time import perf_counter
from urllib.parse import urlsplit

from ..config import _is_loopback
from ..providers._http import client
from .base import MalformedDecision
from .jev import systemone_answers, systemone_questions
from .structured import validate

MODEL = "laya"


class HttpDecider:
    text_only = True

    def __init__(self, model=MODEL, *, base_url="http://127.0.0.1:8199/v1"):
        self.model = model or MODEL
        self.base_url = base_url.rstrip("/")
        host = urlsplit(self.base_url).hostname
        if not _is_loopback(host):
            raise ValueError("http decider URL must be loopback (127.0.0.1 or ::1)")
        self.name = f"http:{self.model}"

    async def decide(self, questions, *, text="", images=(), state=None):
        if not questions:
            return []
        validate(questions)
        if images and not text and not state:
            raise ValueError("http decider reads text only and got only a screenshot")
        start = perf_counter()
        body = {
            "model": self.model,
            "state": {"text": text, "context": state or {}},
            "questions": systemone_questions(questions),
        }
        response = await client(self.base_url).post(f"{self.base_url}/systemone", json=body, timeout=10)
        if response.status_code >= 400:
            raise MalformedDecision(f"http decider answered HTTP {response.status_code}")
        try:
            return systemone_answers(questions, response.json(), self.name, start)
        except (ValueError, RecursionError):
            raise MalformedDecision("http decider sent no usable answers") from None


def create(model, config):
    return HttpDecider(model or MODEL, base_url=config.base_url("http") or "http://127.0.0.1:8199/v1")
