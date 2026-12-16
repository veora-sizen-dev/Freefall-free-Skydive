"""The target check, offline: does the visible target name the entity the task named?

Slice one of public #131: the question kind and the offline heuristic the other
slices stand on. Nothing asks it yet, so no verdict moves.
"""

import asyncio

import pytest

from freefall.decide import base
from freefall.decide.local import LocalDecider, entity_words, matches_entity


def answer(visible: str, entity: str) -> float:
    decider = LocalDecider()
    got = asyncio.run(
        decider.decide(
            [base.target_matches()],
            text="tell Anna I'm late",
            state={"visible": visible, "entity": entity},
        )
    )
    assert got[0].name == "target_matches" and got[0].kind == "predicate"
    return got[0].probability


def test_the_heuristic_is_the_answer_the_decider_gives():
    assert matches_entity("Chats - Anna Muller", "Anna") == 1.0
    assert matches_entity("Chats - Priya", "Anna") == 0.0
    assert matches_entity("Chats - Anna", "Anna Muller") == 0.5
    assert matches_entity("Chats - Priya", "Anna") == answer("Chats - Priya", "Anna")


def test_the_question_is_a_predicate_with_no_options():
    q = base.target_matches()
    assert q.name == "target_matches" and q.kind == "predicate"
    assert q.options is None and q.levels is None
    assert "target_matches" in base.__all__


def test_the_right_chat_matches():
    assert answer("Chats - Anna Muller", "Anna") == 1.0


def test_another_chat_is_a_mismatch():
    assert answer("Chats - Anna Muller", "Priya") == 0.0


def test_a_name_that_merely_starts_the_same_is_not_the_same_person():
    # "Anna" is not in "annabelle": a Latin word has to be the whole word.
    assert answer("Chats - Annabelle Lee", "Anna") == 0.0


def test_half_the_name_is_unsure_not_a_pass():
    # Enough to confirm, not enough to block.
    assert answer("Chats - Anna", "Anna Muller") == 0.5


def test_reading_the_title_the_way_a_reader_does():
    # Fullwidth text, case and invisible characters do not hide the name.
    assert answer("CHAT WITH AN\u200bNA", "anna") == 1.0
    assert answer("Ｃｈａｔ　－　Ａｎｎａ", "Anna") == 1.0


def test_a_script_without_spaces_still_matches():
    assert answer("聊天 - 安娜", "安娜") == 1.0


@pytest.mark.parametrize("entity", ["", "   ", "?"])
def test_nothing_named_is_unsure(entity):
    # Nothing to compare is not evidence of a mismatch.
    assert answer("Chats - anyone", entity) == 0.5


def test_the_entity_words_skip_one_letter_initials():
    assert entity_words("Anna M. Muller") == ["anna", "muller"]


def test_a_task_with_no_state_falls_back_to_the_text():
    got = asyncio.run(LocalDecider().decide([base.target_matches()], text="tell Anna I'm late"))
    assert got[0].probability == 0.5  # no entity to compare, so unsure


def test_the_other_questions_are_unchanged():
    got = asyncio.run(
        LocalDecider().decide([base.needs_replan(), base.risk(), base.addressed_to_agent()], text="open Safari")
    )
    assert [a.name for a in got] == ["needs_replan", "risk", "addressed_to_agent"]
    assert got[0].probability == 0.1
    assert got[1].score == 0
    assert got[2].probability == 0.85
