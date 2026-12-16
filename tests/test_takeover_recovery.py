"""Only one of the three interrupts the run can get is the user.

A key or the mouse raises "user ...", the stale-plan watch raises
"needs_replan" and a line the client rejected raises "command rejected"
(server/dispatch.py). The flag carried no reason, so the run recovered from all
three as a takeover: it waited for the user's keyboard to go idle and told the
model the user had interrupted. A replan then stalled behind someone typing in
another app, the model was told a false thing about the user, and on the last
turn the wait was skipped and the takeover was lost, ending as max_turns.

Offline: scripted planner, fake decider, synthetic frames, dry-run backend.
"""

import asyncio

from freefall.act.executor import Executor
from freefall.act.quartz import DryRunBackend
from freefall.brain import Brain, BrainConfig
from freefall.capture.ring import FrameRing
from freefall.clock import SessionClock
from freefall.decide.fake import FakeDecider
from freefall.providers.fake import FakeProvider
from freefall.safety.gate import SafetyGate
from freefall.safety.killswitch import KillSwitch
from freefall.types import DisplayGeometry, Frame

DISPLAY = DisplayGeometry(1, 0, 0, 1512, 982, 2.0)
TAKEOVER = "The user interrupted; re-check the screen before acting."


class Interrupting(FakeProvider):
    """Raises one interrupt while the turn is still running."""

    def __init__(self, *args, reason="user key_down", **kwargs):
        super().__init__(*args, **kwargs)
        self.reason = reason
        self.brain = None
        self.fired = False

    async def stream(self, messages, **kwargs):
        async for chunk in super().stream(messages, **kwargs):
            yield chunk
            if not self.fired:
                self.fired = True
                self.brain.interrupt(self.reason)


class Idle:
    """The user's keyboard as the CLI reports it (cli.py sets brain.user_idle):
    the values in turn, the last one from then on."""

    def __init__(self, *values):
        self.values = list(values)
        self.calls = 0

    def __call__(self):
        self.calls += 1
        return self.values.pop(0) if len(self.values) > 1 else self.values[0]


def make(script, reason="user key_down", idle=None, **cfg):
    clock = SessionClock()
    ring = FrameRing()
    ring.push(Frame(b"\xff\xd8jpeg", 1280, 831, clock.now(), display=DISPLAY))
    killswitch = KillSwitch()
    provider = Interrupting(script=script, chunk=1024, reason=reason)
    decider = FakeDecider({"risk": 0, "step_done": 0.9})
    printed: list[str] = []
    brain = Brain(
        provider=provider,
        decider=decider,
        ring=ring,
        executor=Executor(DryRunBackend(), clock, killswitch),
        gate=SafetyGate(decider),
        clock=clock,
        killswitch=killswitch,
        config=BrainConfig(**{"max_turns": 2, "max_seconds": 30, "app_response_timeout_s": 0.01, **cfg}),
        printer=printed.append,
    )
    provider.brain = brain
    brain.user_idle = idle
    return brain, provider, printed


def turn_context(provider, turn):
    return provider.calls[turn]["messages"][1].content


def test_a_rejected_line_does_not_tell_the_model_the_user_interrupted():
    brain, provider, printed = make(["click 10 10\n", 'say "trying another way"\n'], reason="command rejected")
    result = asyncio.run(brain.run("open the window"))
    assert result.turns == 2  # the run planned again, as it did before
    assert TAKEOVER not in turn_context(provider, 1)
    assert not any("waiting for the user to be idle" in line for line in printed)


def test_a_replan_does_not_wait_for_the_users_keyboard():
    idle = Idle(0.0, 0.0, 2.0)  # the user is typing in another app
    brain, provider, _ = make(["click 10 10\n", 'say "replanning"\n'], reason="needs_replan", idle=idle)
    result = asyncio.run(brain.run("open the window"))
    assert result.turns == 2
    assert idle.calls == 0  # a screen that changed on its own is no reason to wait for a keyboard
    assert TAKEOVER not in turn_context(provider, 1)


def test_a_takeover_still_waits_for_the_user_to_be_idle():
    idle = Idle(0.0, 2.0)
    brain, provider, printed = make(["click 10 10\n", 'say "going on"\n'], reason="user key_down", idle=idle)
    asyncio.run(brain.run("open the window"))
    assert idle.calls >= 1 and idle.calls < 10
    assert TAKEOVER in turn_context(provider, 1)
    assert any("waiting for the user to be idle" in line for line in printed)


def test_a_takeover_on_the_last_turn_ends_the_run_as_stopped():
    brain, provider, _ = make("click 10 10\n", max_turns=1)
    result = asyncio.run(brain.run("open the window"))
    assert (result.status, result.summary) == ("stopped", "the user took over")
    assert not brain.interrupted.is_set()


def test_a_takeover_past_the_deadline_ends_the_run_instead_of_waiting():
    brain, provider, _ = make(["click 10 10\n", 'say "going on"\n'], idle=Idle(0.0), max_seconds=1.0)
    result = asyncio.run(asyncio.wait_for(brain.run("open the window"), 5))
    assert result.status == "stopped" and result.summary == "the user took over"
    assert "time limit" in (result.error or "")
