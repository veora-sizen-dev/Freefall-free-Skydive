"""How the CLI reports a failure: an error, a non-zero exit, and JSON when asked.

A script reads the exit code and one line on stderr, and a command that offers
--json gives it one object on stdout. Three configuration mistakes in `run`
escaped as a traceback, and a config error in a --json command printed prose
on stderr and nothing on stdout, while `notes --json` already answered in JSON.
"""

from __future__ import annotations

import json

from freefall.cli import main


def test_an_unknown_provider_is_an_error_not_a_traceback(tmp_path, capsys):
    code = main(["run", "--text", "x", "--provider", "bogus:y", "--runs-dir", str(tmp_path / "runs")])
    assert code == 2
    err = capsys.readouterr().err
    assert err.startswith("error: unknown provider vendor 'bogus'")
    assert "Traceback" not in err


def test_a_provider_spec_without_a_model_is_an_error(tmp_path, capsys):
    code = main(["run", "--text", "x", "--provider", "openai:", "--runs-dir", str(tmp_path / "runs")])
    assert code == 2
    err = capsys.readouterr().err
    assert err.startswith("error: provider spec 'openai:' needs a model")
    assert "Traceback" not in err


def test_a_runs_dir_that_cannot_be_created_is_an_error(tmp_path, capsys):
    blocker = tmp_path / "a-file"
    blocker.write_text("not a directory", encoding="utf-8")
    code = main(["run", "--text", "x", "--runs-dir", str(blocker / "runs")])
    assert code == 2
    err = capsys.readouterr().err
    assert err.startswith("error: cannot write the run log in")
    assert "Traceback" not in err


def test_a_json_command_answers_a_config_error_in_json(tmp_path, capsys):
    code = main(["models", "--provider", "vercel", "--json", "--config", str(tmp_path / "missing.toml")])
    assert code == 2
    out, err = capsys.readouterr()
    assert err == ""
    payload = json.loads(out)  # exactly one object, nothing else on stdout
    assert payload["ok"] is False
    assert "cannot read config" in payload["error"]


def test_the_same_error_without_json_stays_on_stderr(tmp_path, capsys):
    code = main(["models", "--provider", "vercel", "--config", str(tmp_path / "missing.toml")])
    assert code == 2
    out, err = capsys.readouterr()
    assert out == ""
    assert err.startswith("error: cannot read config")


def test_notes_json_keeps_answering_in_json(tmp_path, capsys):
    """The shape `models` now follows, pinned where it already worked."""
    code = main(["notes", "--json", "--config", str(tmp_path / "missing.toml")])
    assert code == 2
    out, err = capsys.readouterr()
    assert err == ""
    assert json.loads(out)["ok"] is False


def _offline_catalog(monkeypatch):
    """A catalog fetch that fails with no cached copy, as a 503 would."""
    from freefall import catalog

    def offline(url, transport=None):
        raise catalog.CatalogError(
            "could not fetch the vercel catalog (ConnectError) and there is no cached copy"
        )

    monkeypatch.setattr(catalog, "fetch", offline)


def _empty_data_dir(tmp_path):
    cfg = tmp_path / "config.toml"
    cfg.write_text('data_dir = "' + str(tmp_path / "data") + '"\n', encoding="utf-8")
    return str(cfg)


def test_models_json_answers_a_catalog_error_in_json(tmp_path, capsys, monkeypatch):
    """An unreachable catalog with no cache is a JSON answer when --json was asked."""
    _offline_catalog(monkeypatch)
    code = main(["models", "--provider", "vercel", "--json", "--refresh", "--config", _empty_data_dir(tmp_path)])
    assert code == 1
    out, err = capsys.readouterr()
    assert err == ""
    payload = json.loads(out)
    assert payload["ok"] is False
    assert "no cached copy" in payload["error"]


def test_models_without_json_keeps_the_catalog_error_on_stderr(tmp_path, capsys, monkeypatch):
    _offline_catalog(monkeypatch)
    code = main(["models", "--provider", "vercel", "--refresh", "--config", _empty_data_dir(tmp_path)])
    assert code == 1
    out, err = capsys.readouterr()
    assert out == ""
    assert err.startswith("error: could not fetch the vercel catalog")
