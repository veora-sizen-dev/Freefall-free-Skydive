"""An MCP `decide` that ends takes down only a Thinking that questions put up.

A planner task shows its own Thinking, and overlapping questions share one.
When a question that started first ends while a task is still planning, or
while another question still reads the screen, the label stays Thinking.
Whatever way the question ends (an answer, an error or a cancellation), the
last question to end, with no task running, puts back Listening.
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest

from freefall.brain.loop import RunResult
from freefall.config import Config
from freefall.server import session as impl
from freefall.server.session import Session
from freefall.types import Frame

QUESTION = {"name": "q", "kind": "predicate", "instructions": "Is a dialog open?"}
FINISHES = ["answer", "error", "cancel"]


def session(cfg):
    """A local session with a fake capture and one frame: no real screen
    capture, so the result does not depend on the screen or on test order."""
    s = Session(cfg)
    s.capture = SimpleNamespace(stop=Mock())
    s.ring.push(Frame(b"\xff\xd8jpeg", 64, 40, s.clock.now()))
    return s


def labels(session):
    return [c.kwargs["label"] for c in session.emit.await_args_list if c.args == ("computer.label.updated",)]


def back_to_listening(s, shown, how):
    """The last question put Listening back. A cancelled call may restore the
    label without waiting to send it, so only the state is required then."""
    assert s.status == "Listening"
    if how == "cancel":
        assert labels(s) in (shown, [*shown, "Listening"])
    else:
        assert labels(s) == [*shown, "Listening"]


class Decider:
    """Each decide call waits until the test ends it."""

    def __init__(self):
        self.calls = []

    async def decide(self, questions, images):
        call = SimpleNamespace(reading=asyncio.Event(), go=asyncio.Event(), fail=False)
        self.calls.append(call)
        call.reading.set()
        await call.go.wait()
        if call.fail:
            raise ValueError("synthetic")
        return []


async def ask(s, decider):
    """Start one decide call and wait until it reads the screen."""
    count = len(decider.calls)
    item = asyncio.create_task(s.call("decide", questions=[QUESTION]))
    while len(decider.calls) == count:
        await asyncio.sleep(0)
    await decider.calls[-1].reading.wait()
    return item, decider.calls[-1]


async def finish(item, call, how):
    if how == "cancel":
        item.cancel()
    else:
        call.fail = how == "error"
        call.go.set()
    try:
        assert await item == []
        assert how == "answer"
    except ValueError as exc:
        assert how == "error" and str(exc) == "synthetic"
    except asyncio.CancelledError:
        assert how == "cancel"


def planner():
    """A fake planner that runs until `end` is set: no model and no actions."""
    planning, end = asyncio.Event(), asyncio.Event()

    async def run(text):
        planning.set()
        await end.wait()
        return RunResult("done", "Synthetic task complete")

    brain = SimpleNamespace(cfg=SimpleNamespace(guide=False), said=[], run=run)
    return brain, planning, end


async def start_task(s, planning):
    task_id = (await s.call("run_task", text="Find the blue rectangle", mode="dry-run"))["task_id"]
    await planning.wait()
    return task_id


def run(body):
    async def main():
        s = session(Config(provider="fake", decider="fake"))
        s.emit = AsyncMock()
        decider = Decider()
        brain, planning, end = planner()
        try:
            with (
                patch.object(impl, "get_decider", return_value=decider),
                patch.object(s, "brain", return_value=brain),
            ):
                await asyncio.wait_for(body(s, decider, planning, end), 5)
        finally:
            end.set()
            for call in decider.calls:
                call.go.set()
            await s.close()

    asyncio.run(main())


@pytest.mark.parametrize("how", FINISHES)
def test_a_question_that_ends_during_a_task_keeps_the_task_thinking(how):
    async def body(s, decider, planning, end):
        item, call = await ask(s, decider)
        task_id = await start_task(s, planning)
        assert s.status == "Thinking"
        await finish(item, call, how)
        assert s.turn_busy() and s.current == task_id
        assert (await s.call("task_status", id=task_id))["state"] == "active"
        assert (await s.call("observe"))["label"] == "Thinking"
        assert labels(s) == ["Thinking"]
        end.set()
        await s.job
        assert labels(s) == ["Thinking", "Listening"] and s.status == "Listening"

    run(body)


@pytest.mark.parametrize("how", FINISHES)
def test_a_question_during_a_task_still_leaves_the_label_to_the_task(how):
    async def body(s, decider, planning, end):
        task_id = await start_task(s, planning)
        item, call = await ask(s, decider)
        await finish(item, call, how)
        assert s.current == task_id and s.status == "Thinking" and labels(s) == ["Thinking"]
        end.set()
        await s.job
        assert labels(s) == ["Thinking", "Listening"]

    run(body)


@pytest.mark.parametrize("how", FINISHES)
@pytest.mark.parametrize("label", ["Working", "Paused", "Waiting for you"])
def test_a_label_set_while_the_question_runs_is_kept(label, how):
    async def body(s, decider, planning, end):
        item, call = await ask(s, decider)
        await start_task(s, planning)
        await s.label(label)
        await finish(item, call, how)
        assert s.status == label and labels(s) == ["Thinking", label]

    run(body)


@pytest.mark.parametrize("how", FINISHES)
@pytest.mark.parametrize("first", ["older", "newer"])
def test_overlapping_questions_keep_thinking_until_the_last_one_ends(first, how):
    async def body(s, decider, planning, end):
        older = await ask(s, decider)
        newer = await ask(s, decider)
        early, late = (older, newer) if first == "older" else (newer, older)
        await finish(*early, how)
        assert s.status == "Thinking" and labels(s) == ["Thinking"]
        await finish(*late, how)
        back_to_listening(s, ["Thinking"], how)

    run(body)


def test_a_question_that_starts_while_thinking_is_sent_joins_it():
    async def body(s, decider, planning, end):
        sending, release = asyncio.Event(), asyncio.Event()
        emit = s.emit

        async def slow(kind, **data):
            await emit(kind, **data)
            if data.get("label") == "Thinking":
                sending.set()
                await release.wait()

        s.emit = slow
        older = asyncio.create_task(s.call("decide", questions=[QUESTION]))
        await sending.wait()
        newer, newer_call = await ask(s, decider)
        release.set()
        while len(decider.calls) < 2:
            await asyncio.sleep(0)
        older_call = decider.calls[1]
        await older_call.reading.wait()
        await finish(older, older_call, "answer")
        assert s.status == "Thinking"
        await finish(newer, newer_call, "answer")
        assert s.status == "Listening" and labels(SimpleNamespace(emit=emit)) == ["Thinking", "Listening"]

    run(body)


@pytest.mark.parametrize("how", FINISHES)
def test_two_questions_and_a_task_keep_the_task_label(how):
    async def body(s, decider, planning, end):
        older = await ask(s, decider)
        await start_task(s, planning)
        newer = await ask(s, decider)
        await finish(*older, how)
        await finish(*newer, how)
        assert s.turn_busy() and s.status == "Thinking" and labels(s) == ["Thinking"]
        end.set()
        await s.job
        assert s.status == "Listening"

    run(body)


def test_a_task_that_ends_first_sets_listening_and_the_question_leaves_it():
    async def body(s, decider, planning, end):
        item, call = await ask(s, decider)
        await start_task(s, planning)
        end.set()
        await s.job
        assert labels(s) == ["Thinking", "Listening"]
        await finish(item, call, "answer")
        assert s.status == "Listening" and labels(s) == ["Thinking", "Listening"]

    run(body)


@pytest.mark.parametrize("how", FINISHES)
def test_a_question_that_ends_during_a_live_turn_still_takes_its_thinking_down(how):
    """A Live batch shows no Thinking of its own, and some of its exits set no
    label: the question's Thinking must not outlive it."""

    async def body(s, decider, planning, end):
        item, call = await ask(s, decider)
        with s.live_turn() as held:
            assert held
            await finish(item, call, how)
            back_to_listening(s, ["Thinking"], how)
        assert not s.turn_busy() and s.status == "Listening"

    run(body)


@pytest.mark.parametrize("how", FINISHES)
def test_a_question_that_ends_after_a_live_turn_lets_go_goes_back_to_listening(how):
    async def body(s, decider, planning, end):
        item, call = await ask(s, decider)
        with s.live_turn() as held:
            assert held  # exits without a label, like a failed target lookup
        await finish(item, call, how)
        back_to_listening(s, ["Thinking"], how)

    run(body)


@pytest.mark.parametrize("how", FINISHES)
def test_a_question_alone_still_goes_back_to_listening(how):
    async def body(s, decider, planning, end):
        await finish(*await ask(s, decider), how)
        back_to_listening(s, ["Thinking"], how)
        shown = labels(s)
        await finish(*await ask(s, decider), how)
        back_to_listening(s, [*shown, "Thinking"], how)

    run(body)


def test_a_failed_thinking_send_leaves_no_question_behind():
    async def body(s, decider, planning, end):
        emit = s.emit
        failed = []

        async def flaky(kind, **data):
            if data.get("label") == "Thinking" and not failed:
                failed.append(kind)
                raise ConnectionError("synthetic send failure")
            await emit(kind, **data)

        s.emit = flaky
        with pytest.raises(ConnectionError):
            await s.call("decide", questions=[QUESTION])
        assert s.status == "Listening" and not decider.calls
        await finish(*await ask(s, decider), "answer")
        assert s.status == "Listening"
        assert labels(SimpleNamespace(emit=emit)) == ["Listening", "Thinking", "Listening"]

    run(body)
