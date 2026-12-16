"""What Freefall prints has to survive the terminal it is printed to.

Three things a terminal can do to a plain `print`: a code page that cannot
encode the character, a reader that goes away (`freefall doctor | head -3`),
and Ctrl-C in the middle of the output. Each of them used to end the command
in a traceback, which is the one thing a person asking for a status report
did not ask for. The CLI now prepares its streams once, at the entry point,
and answers all three the way a shell program should.
"""

from __future__ import annotations

import os
import subprocess
import sys

import pytest

from freefall import cli


def run_cli(*argv: str, stdout=None, env_extra: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.update(env_extra or {})
    return subprocess.run(
        [sys.executable, "-m", "freefall.cli", *argv],
        stdout=stdout if stdout is not None else subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=False,
        env=env,
        timeout=120,
    )


def test_a_character_the_code_page_cannot_encode_does_not_end_in_a_traceback():
    """`freefall run --live --provider fake:→` names the provider back to the
    user. On a cp1252 console that name has no byte, and the message used to
    die on the way out."""
    done = run_cli(
        "run", "--live", "--provider", "fake:\u2192", "--text", "hi", env_extra={"PYTHONIOENCODING": "cp1252"}
    )
    assert b"Traceback" not in done.stderr, done.stderr.decode("utf-8", "replace")
    assert done.returncode == 2, done.stderr.decode("utf-8", "replace")
    printed = done.stdout + done.stderr
    assert b"scripted model" in printed
    assert b"\\u2192" in printed  # escaped, not dropped, and not a crash


def test_a_reader_that_goes_away_does_not_end_in_a_traceback():
    """The shape of `freefall doctor | head -3`: the reader is gone before the
    command has finished printing."""
    read_fd, write_fd = os.pipe()
    os.close(read_fd)
    try:
        done = run_cli("--help", stdout=write_fd)
    finally:
        os.close(write_fd)
    assert b"Traceback" not in done.stderr, done.stderr.decode("utf-8", "replace")
    assert b"Exception ignored" not in done.stderr, done.stderr.decode("utf-8", "replace")
    assert done.returncode in (0, 141), done.stderr.decode("utf-8", "replace")


def test_ctrl_c_while_a_command_runs_stops_with_130(monkeypatch, capsys):
    def interrupted(_args):
        raise KeyboardInterrupt

    monkeypatch.setattr(cli, "cmd_doctor", interrupted)
    assert cli.main(["doctor"]) == 130
    assert "Ctrl-C" in capsys.readouterr().err


@pytest.mark.skipif(sys.platform == "win32", reason="SIGPIPE and pipes are POSIX")
def test_the_pipe_case_really_writes_more_than_a_pipe_holds():
    """Guard for the test above: `--help` is long enough that a closed reader
    is reached, so the case cannot pass just by printing nothing."""
    done = run_cli("--help")
    assert done.returncode == 0
    assert len(done.stdout) > 512
