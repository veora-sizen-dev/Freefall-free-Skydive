"""The task database either opens or says which file and what to do.

A `tasks.sqlite` written by another build has the right file name and the
wrong columns. `CREATE TABLE IF NOT EXISTS` accepts it, so the failure used to
wait for the first write and land in the middle of a task as
`OperationalError: no such column: status`, with no file named and no way out.
"""

from __future__ import annotations

import sqlite3

import pytest

from freefall.tasks import SCHEMA_VERSION, TaskStore, TaskStoreError


def make_db(path, tables: dict[str, str]) -> None:
    db = sqlite3.connect(path)
    for name, columns in tables.items():
        db.execute(f"CREATE TABLE {name} ({columns})")
    db.commit()
    db.close()


def test_a_fresh_store_opens_and_round_trips(tmp_path):
    store = TaskStore(tmp_path / "tasks.sqlite")
    t = store.add("Search for Jev")
    store.note_for(t.id, "typed J E V")
    store.log("step", "pressed Return", task_id=t.id)
    store.close()
    again = TaskStore(tmp_path / "tasks.sqlite")
    assert again.get(t.id).title == "Search for Jev"
    assert again.notes(t.id) == ["typed J E V"]
    assert again.db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    again.close()


@pytest.mark.parametrize(
    "tables, why",
    [
        (
            {"tasks": "id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, created REAL, updated REAL"},
            "missing column",
        ),
        (
            {"tasks": "id INTEGER PRIMARY KEY AUTOINCREMENT, headline TEXT, status TEXT, created REAL, updated REAL"},
            "renamed",
        ),
        (
            {"tasks": "id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, status TEXT, created TEXT, updated REAL"},
            "type",
        ),
        ({"people": "id INTEGER PRIMARY KEY, name TEXT"}, "foreign"),
    ],
)
def test_a_database_this_build_did_not_write_is_refused_by_name(tmp_path, tables, why):
    path = tmp_path / "tasks.sqlite"
    make_db(path, tables)
    with pytest.raises(TaskStoreError) as caught:
        TaskStore(path)
    message = str(caught.value)
    assert str(path) in message  # names the file
    assert "Move it aside" in message  # names the way out
    assert isinstance(caught.value, sqlite3.Error)  # a caller that catches sqlite3.Error still reports it


def test_a_newer_schema_with_extra_columns_still_opens(tmp_path):
    path = tmp_path / "tasks.sqlite"
    TaskStore(path).close()
    db = sqlite3.connect(path)
    db.execute("ALTER TABLE tasks ADD COLUMN priority INTEGER")
    db.commit()
    db.close()
    store = TaskStore(path)
    assert store.add("after the upgrade").title == "after the upgrade"
    store.close()


def test_a_file_that_is_not_a_database_is_refused_by_name(tmp_path):
    path = tmp_path / "tasks.sqlite"
    path.write_bytes(b"this is not a database, it is a note to self")
    with pytest.raises(TaskStoreError) as caught:
        TaskStore(path)
    assert str(path) in str(caught.value) and "Move it aside" in str(caught.value)


def test_a_directory_where_the_database_belongs_is_refused_by_name(tmp_path):
    path = tmp_path / "tasks.sqlite"
    path.mkdir()
    with pytest.raises(TaskStoreError) as caught:
        TaskStore(path)
    assert str(path) in str(caught.value)


def test_an_in_memory_store_has_no_file_to_name():
    store = TaskStore()
    assert store.add("x").id == 1
    store.close()


def test_a_database_from_a_newer_build_is_refused_by_name(tmp_path):
    path = tmp_path / "tasks.sqlite"
    TaskStore(path).close()
    db = sqlite3.connect(path)
    db.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 4}")
    db.commit()
    db.close()
    with pytest.raises(TaskStoreError) as caught:
        TaskStore(path)
    assert str(path) in str(caught.value) and "newer version" in str(caught.value)


def test_a_database_from_before_versioning_is_adopted(tmp_path):
    # A build that stamped no user_version wrote the same columns: keep the history.
    path = tmp_path / "tasks.sqlite"
    TaskStore(path).close()
    db = sqlite3.connect(path)
    db.execute("PRAGMA user_version = 0")
    db.commit()
    db.close()
    store = TaskStore(path)
    assert store.db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    assert store.add("kept").id >= 1
    store.close()
