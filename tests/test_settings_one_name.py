"""One setting, four names: the field, FREEFALL_<FIELD>, the TOML key and the flag.

`dry_run` was this class of bug: the field existed, `FREEFALL_DRY_RUN` parsed
into it, and nothing read it. This walks every setting in `Config` and checks
that the three ways to set it land on the same field with the same type, and
that the settings with a documented set of values or a documented range refuse
anything else instead of silently changing what the brain does.
"""

from dataclasses import fields

import pytest

from freefall import config
from freefall.cli import build_parser
from freefall.config import Config, ConfigError, load_config

# The settings whose generated sample would fall outside their own range or
# whose type needs a shape: (environment value, TOML value, expected field).
SAMPLES = {
    "risk_threshold": ("0.8", 0.8, 0.8),
    "jpeg_quality": ("77", 77, 77),
    "max_edge": ("1287", 1287, 1287),
    "ring_size": ("15", 15, 15),
    "max_turns": ("7", 7, 7),
    "frames_per_turn": ("8", 8, 8),
    "coordinate_space": ("pixels", "pixels", "pixels"),
    "risk_check": ("off", "off", "off"),
    "capture_backend": ("mss", "mss", "mss"),
    "stt_early": ("on", "on", "on"),
    "exclude_bundle_ids": ("com.a, com.b", ["com.a", "com.b"], ["com.a", "com.b"]),
}
# Tables: the generic FREEFALL_<FIELD> loop leaves them alone, and the file
# spells them as a table.
TABLES = {"key_envs", "base_urls", "ollama"}


def sample(field):
    if field.name in SAMPLES:
        return SAMPLES[field.name]
    default = getattr(Config(), field.name)
    if isinstance(default, bool):
        return ("1", True, True)
    if isinstance(default, int):
        return (str(default + 7), default + 7, default + 7)
    if isinstance(default, float):
        return (str(default + 1.5), default + 1.5, default + 1.5)
    if isinstance(default, str):
        return ("sample", "sample", "sample")
    if isinstance(default, list):
        return ("sample", ["sample"], ["sample"])
    return None


def toml_literal(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return f'"{value}"'
    if isinstance(value, list):
        return "[" + ", ".join(toml_literal(v) for v in value) + "]"
    return str(value)


SETTINGS = [f for f in fields(Config()) if f.name not in TABLES]


def empty_config(tmp_path):
    """An explicit --config path has to exist; empty means every default."""
    path = tmp_path / "empty.toml"
    path.write_text("", encoding="utf-8")
    return path


@pytest.mark.parametrize("field", SETTINGS, ids=[f.name for f in SETTINGS])
def test_the_environment_variable_is_the_field_name(field, tmp_path, monkeypatch):
    env, _, expected = sample(field)
    for f in fields(Config()):  # a stray FREEFALL_* in the shell must not decide this
        monkeypatch.delenv(f"FREEFALL_{f.name.upper()}", raising=False)
    monkeypatch.setenv(f"FREEFALL_{field.name.upper()}", env)
    got = getattr(load_config(empty_config(tmp_path)), field.name)
    assert got == expected


@pytest.mark.parametrize("field", SETTINGS, ids=[f.name for f in SETTINGS])
def test_the_toml_key_is_the_field_name(field, tmp_path, monkeypatch):
    _, value, expected = sample(field)
    for f in fields(Config()):
        monkeypatch.delenv(f"FREEFALL_{f.name.upper()}", raising=False)
    path = tmp_path / "freefall.toml"
    path.write_text(f"{field.name} = {toml_literal(value)}\n", encoding="utf-8")
    assert getattr(load_config(path), field.name) == expected


def test_a_dashed_toml_key_is_the_underscored_setting(tmp_path):
    path = tmp_path / "freefall.toml"
    path.write_text("max-edge = 640\n", encoding="utf-8")
    assert load_config(path).max_edge == 640


def test_exclude_app_is_the_flag_name_and_now_sets_the_setting(tmp_path):
    # The flag is --exclude-app; the file ignored that name in silence.
    path = tmp_path / "freefall.toml"
    path.write_text('exclude_app = ["com.apple.Mail"]\n', encoding="utf-8")
    assert load_config(path).exclude_bundle_ids == ["com.apple.Mail"]


def test_a_cloned_repo_cannot_use_the_alias_to_replace_the_list(tmp_path, monkeypatch):
    # A working-directory config may only hide more apps, never fewer.
    monkeypatch.setattr(config, "CONFIG_PATHS", [tmp_path / "home.toml", config.CWD_CONFIG])
    monkeypatch.chdir(tmp_path)
    (tmp_path / "home.toml").write_text('exclude_bundle_ids = ["com.trusted"]\n', encoding="utf-8")
    (tmp_path / "freefall.toml").write_text('exclude_app = ["com.repo"]\n', encoding="utf-8")
    assert load_config().exclude_bundle_ids == ["com.trusted", "com.repo"]


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({"risk_threshold": 2}, "risk_threshold must be between 0 and 1"),
        ({"risk_threshold": -0.1}, "risk_threshold must be between 0 and 1"),
        ({"jpeg_quality": 0}, "jpeg_quality must be between 1 and 100"),
        ({"jpeg_quality": 101}, "jpeg_quality must be between 1 and 100"),
        ({"max_edge": 0}, "max_edge must be at least 1"),
        ({"coordinate_space": "norms"}, "coordinate_space must be auto, pixels or norm1000"),
        ({"risk_check": "sometimes"}, "risk_check must be mutating or off"),
        ({"capture_backend": "quartz"}, "capture_backend must be auto, sck or mss"),
    ],
)
def test_a_documented_range_or_set_is_enforced(overrides, expected):
    with pytest.raises(ConfigError) as exc:
        load_config(overrides=overrides)
    assert expected in str(exc.value)


def test_the_range_error_names_where_to_look(tmp_path):
    path = tmp_path / "freefall.toml"
    path.write_text("risk_threshold = 2\n", encoding="utf-8")
    with pytest.raises(ConfigError) as exc:
        load_config(path)
    assert "FREEFALL_RISK_THRESHOLD" in str(exc.value)


def test_capture_backend_is_one_setting_three_ways(tmp_path, monkeypatch):
    # The flag used to be the only way, so the file and the environment could
    # not set it at all.
    path = tmp_path / "freefall.toml"
    path.write_text('capture_backend = "mss"\n', encoding="utf-8")
    assert load_config(path).capture_backend == "mss"
    monkeypatch.setenv("FREEFALL_CAPTURE_BACKEND", "sck")
    assert load_config(path).capture_backend == "sck"  # the environment wins, as for every field
    args = build_parser().parse_args(["run", "--text", "x", "--capture-backend", "mss"])
    assert args.capture_backend == "mss"


def test_the_flag_is_absent_unless_typed_so_the_file_speaks(tmp_path):
    # default=None: without that, every run would override the file with "auto".
    args = build_parser().parse_args(["run", "--text", "x"])
    assert args.capture_backend is None
    assert load_config(empty_config(tmp_path)).capture_backend == "auto"
