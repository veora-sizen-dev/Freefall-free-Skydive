"""Regression tests: refused/denied commands must not trigger app-response watchers or KeyError('cmd_id')."""
import asyncio
import json
from io import BytesIO

from PIL import Image

from freefall.brain.loop import Brain, BrainConfig
from freefall.clock import ActionTiming, SessionClock
from freefall.config import Config
from freefall.decide.fake import FakeDecider
from freefall.providers.fake import FakeProvider
from freefall.safety.gate import SafetyGate
from freefall.server.session import Session
from freefall.types import Frame


def jpeg(color="white", w=128, h=96):
    buf = BytesIO()
    Image.new("RGB", (w, h), color).save(buf, "JPEG")
    return buf.getvalue()


class AckingWS:
    """In-memory client that acks computer.commands and pushes a changed frame."""

    def __init__(self, session, *, on_command=None):
        self.s = session
        self.on_command = on_command
        self.events = []
        self.seq = 1

    async def send(self, msg):
        if not isinstance(msg, str):
            return
        ev = json.loads(msg)
        self.events.append(ev)
        if ev["type"] == "computer.commands":
            cmd = ev["data"]["cmds"][0]
            if self.on_command:
                self.on_command(cmd)
            self.seq += 1
            self.s.ring.push(
                Frame(jpeg("blue" if self.seq % 2 else "green"), 128, 96, self.s.clock.now() + 0.05, changed=True),
                seq=self.seq,
            )
            # Let any background app-response watcher observe the new frame.
            await asyncio.sleep(0.03)
            self.s.resolve(cmd["cmd_id"], dict(cmd_id=cmd["cmd_id"], at=1, ok=True, error=""))


def make_session(mode):
    cfg = Config(
        provider="openrouter:test/planner",
        decider="fake",
        app_response_timeout_s=0.5,
        max_turns=3,
    )
    s = Session(cfg, ws=None)
    s.local = False
    s.modes = {"dry-run", "background", "guide"}
    s.mode = mode
    s.ring.push(Frame(jpeg("white"), 128, 96, s.clock.now(), changed=True), seq=1)
    return s


def test_guide_mode_refused_command_with_frame_change_does_not_crash(monkeypatch):
    planner = FakeProvider(script=['click 10 10\nsay "Click the button."\npoint 10 10 "Button"\n'])
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)
    monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: FakeDecider({"step_done": 0.95}))

    async def go():
        s = make_session("guide")
        s.ws = AckingWS(s)
        try:
            b = s.brain(planning=True)
            t = s.tasks.add("where do I click?", activate=True)
            s.current = t.id
            await s.plan(b, t)
            errors = [e for e in s.ws.events if e["type"] == "error"]
            assert errors == [], errors
            assert t.id not in s.stopped
            assert s.tasks.get(t.id).status == "done"
            refused = [m for m in b.timings if m.command == "click 10 10"]
            assert len(refused) == 1 and refused[0].app_response_t is None
        finally:
            await s.close()

    asyncio.run(go())


def test_background_mode_global_shortcut_recovery_with_frame_change_does_not_crash(monkeypatch):
    planner = FakeProvider(script=['press cmd+space\ntype "Safari"\n', 'open "Safari"\ndone "Opened Safari"\n'])
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)
    monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: FakeDecider({"step_done": 0.95}))

    async def go():
        s = make_session("background")

        def on_cmd(cmd):
            if cmd["line"].startswith("open "):
                s.state["frontmost_app"] = "Safari"

        s.ws = AckingWS(s, on_command=on_cmd)
        try:
            b = s.brain(planning=True)
            t = s.tasks.add("open Safari", activate=True)
            s.current = t.id
            await s.plan(b, t)
            errors = [e for e in s.ws.events if e["type"] == "error"]
            assert errors == [], errors
            assert t.id not in s.stopped
            assert s.tasks.get(t.id).status == "done"
            refused = [m for m in b.timings if m.command == "press cmd+space"]
            assert len(refused) == 1 and refused[0].app_response_t is None
        finally:
            await s.close()

    asyncio.run(go())


def test_denied_lines_skip_app_response_watcher():
    from freefall.act.executor import Executor
    from freefall.act.quartz import DryRunBackend
    from freefall.capture.ring import FrameRing

    async def go():
        clock = SessionClock()
        ring = FrameRing(4)
        ring.push(Frame(jpeg("white"), 128, 96, clock.now(), changed=True), seq=1)

        class TwoChunkProvider(FakeProvider):
            async def stream(self, *args, **kwargs):
                yield 'type "sudo rm -rf /"\n'
                ring.push(Frame(jpeg("red"), 128, 96, clock.now() + 0.05, changed=True), seq=2)
                await asyncio.sleep(0.03)
                yield 'say "blocked"\n'

        brain = Brain(
            provider=TwoChunkProvider(),
            decider=FakeDecider({"risk": 0}),
            ring=ring,
            executor=Executor(DryRunBackend(), clock, live=True),
            gate=SafetyGate(FakeDecider({"risk": 0}), live=True),
            clock=clock,
            printer=lambda _: None,
            config=BrainConfig(max_turns=1, dry_run=False, replan_check=False, early_done_threshold=None),
        )
        await brain.run("clean up")
        denied = [m for m in brain.timings if m.command == 'type "sudo rm -rf /"']
        assert len(denied) == 1 and denied[0].app_response_t is None

    asyncio.run(go())


def test_report_updates_skips_timings_without_cmd_id(monkeypatch):
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: FakeProvider())
    monkeypatch.setattr("freefall.server.session.get_decider", lambda *_: FakeDecider())

    async def go():
        s = make_session("guide")
        s.ws = AckingWS(s)
        try:
            sb = s.brain(planning=True)
            t = ActionTiming(1, 1, "click 10 10", 0.0, 0.0, 0.0, 0.0, 0.0, dispatched_t=0.1, app_response_t=0.2)
            sb.timings.append(t)
            await sb.report_updates()
            assert not any(e["type"] == "clock.report" for e in s.ws.events)
        finally:
            await s.close()

    asyncio.run(go())
