"""attention.json path contract: one write target, one read search order, atomic writes, and the
key names Limitless's `tests/test_glide_contract.py` pins. Synthetic homes only; no real profile."""

import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from glide_plugin import attention

ANCHOR = 1894708800.0
# Key names Limitless's contract test pins (glide/attention.py at 0ca262c6).
TOP_KEYS = {"block", "queue", "resume", "nudged"}
BLOCK_KEYS = {"start", "end", "minutes"}
QUEUE_KEYS = {"title", "body", "cls", "at"}
RESUME_KEYS = {"saved", "night", "title", "last_asks", "queued"}
EMPTY = {"block": None, "queue": [], "resume": None, "nudged": ""}


@pytest.fixture
def user(tmp_path, monkeypatch):
    """A fake user home with no Hermes env, so every search location is under tmp_path."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    monkeypatch.delenv(attention.ENV_PATH, raising=False)
    monkeypatch.delenv("HERMES_HOME", raising=False)
    return tmp_path


def touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{}")
    return path


def test_write_precedence_env_then_profile_then_state(user, tmp_path, monkeypatch):
    profile = tmp_path / "prof"
    assert attention.resolve_attention_path() == user / ".local/state/glide/attention.json"
    assert attention.resolve_attention_path(profile) == profile / "glide/attention.json"
    monkeypatch.setenv(attention.ENV_PATH, str(tmp_path / "x" / "a.json"))
    assert attention.resolve_attention_path(profile) == tmp_path / "x" / "a.json"
    assert attention.resolve_attention_path() == tmp_path / "x" / "a.json"


def test_empty_env_is_ignored_and_tilde_expands(user, tmp_path):
    assert attention.resolve_attention_path(tmp_path / "p", env={attention.ENV_PATH: "  "}) == tmp_path / "p/glide/attention.json"
    assert attention.resolve_attention_path(env={attention.ENV_PATH: "~/a.json"}) == user / "a.json"


def test_explicit_env_mapping_beats_process_env(user, tmp_path, monkeypatch):
    monkeypatch.setenv(attention.ENV_PATH, str(tmp_path / "proc.json"))
    assert attention.resolve_attention_path(env={}) == user / ".local/state/glide/attention.json"


def test_read_search_order_is_exact(user, tmp_path, monkeypatch):
    hermes = tmp_path / "hermes"
    monkeypatch.setenv("HERMES_HOME", str(hermes))
    monkeypatch.setenv(attention.ENV_PATH, str(tmp_path / "env.json"))
    assert attention.attention_read_candidates() == [
        tmp_path / "env.json",
        hermes / "glide/attention.json",
        user / ".hermes/profiles/tek/glide/attention.json",
        user / ".local/state/glide/attention.json",
        user / ".config/glide/attention.json",
    ]


def test_read_candidates_dedupe_and_skip_unset(user, tmp_path):
    same = user / ".local/state"
    assert attention.attention_read_candidates(same, env={}) == [
        same / "glide/attention.json",
        user / ".hermes/profiles/tek/glide/attention.json",
        user / ".config/glide/attention.json",
    ]
    assert len(attention.attention_read_candidates(env={})) == 3


def test_find_takes_first_existing_in_order(user, tmp_path, monkeypatch):
    assert attention.find_attention_path() is None
    config = touch(user / ".config/glide/attention.json")
    assert attention.find_attention_path() == config
    state = touch(user / ".local/state/glide/attention.json")
    assert attention.find_attention_path() == state
    tek = touch(user / ".hermes/profiles/tek/glide/attention.json")
    assert attention.find_attention_path() == tek
    hermes = touch(tmp_path / "hermes/glide/attention.json")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "hermes"))
    assert attention.find_attention_path() == hermes
    env = touch(tmp_path / "env.json")
    monkeypatch.setenv(attention.ENV_PATH, str(env))
    assert attention.find_attention_path() == env


def test_env_pointing_at_missing_file_falls_through(user, tmp_path, monkeypatch):
    monkeypatch.setenv(attention.ENV_PATH, str(tmp_path / "missing.json"))
    state = touch(user / ".local/state/glide/attention.json")
    assert attention.find_attention_path() == state


def test_save_and_load_follow_the_write_target(user, tmp_path, monkeypatch):
    profile = tmp_path / "prof"
    attention.save(profile, {"nudged": "a"})
    assert json.loads((profile / "glide/attention.json").read_text()) == {"nudged": "a"}
    monkeypatch.setenv(attention.ENV_PATH, str(tmp_path / "deep" / "dir" / "x.json"))
    attention.save(profile, {"nudged": "b"})
    assert attention.load(profile) == {"nudged": "b"}
    assert (profile / "glide/attention.json").read_text().count("a") == 1  # untouched
    # What an external reader finds is what the writer wrote.
    assert attention.find_attention_path(profile) == tmp_path / "deep/dir/x.json"


def test_default_write_lands_in_state_dir(user):
    path = attention.resolve_attention_path()
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"nudged": "z"}))
    assert attention.find_attention_path() == path


def test_save_is_atomic_and_leaves_no_temp_files(user, tmp_path, monkeypatch):
    attention.save(tmp_path, {"nudged": "old"})
    target = tmp_path / "glide/attention.json"
    real = os.replace

    def boom(src, dst):
        raise OSError("disk gone")
    monkeypatch.setattr(attention.os, "replace", boom)
    with pytest.raises(OSError):
        attention.save(tmp_path, {"nudged": "new"})
    monkeypatch.setattr(attention.os, "replace", real)
    assert json.loads(target.read_text()) == {"nudged": "old"}  # reader never sees a partial or new file
    assert sorted(p.name for p in target.parent.iterdir()) == ["attention.json"]


def test_save_replaces_in_place_with_no_stale_tmp(user, tmp_path):
    for n in range(3):
        attention.save(tmp_path, {"nudged": str(n)})
    assert [p.name for p in (tmp_path / "glide").iterdir()] == ["attention.json"]


def test_missing_and_malformed_load_the_empty_contract(user, tmp_path):
    assert attention.load(tmp_path) == EMPTY
    (tmp_path / "glide").mkdir()
    (tmp_path / "glide/attention.json").write_text('{"block": {"start": ')
    assert attention.load(tmp_path) == EMPTY
    (tmp_path / "glide/attention.json").write_text("[1]")
    assert attention.load(tmp_path) == EMPTY


def test_writer_states_match_the_limitless_contract(user, tmp_path):
    """Replays Limitless's `writer_states` steps and checks the key sets it pins."""
    at = datetime.fromtimestamp(ANCHOR, timezone.utc)
    f = tmp_path / "glide/attention.json"
    read = lambda: json.loads(f.read_text())  # noqa: E731

    assert attention.load(tmp_path) == EMPTY
    attention.start_block(tmp_path, 50, at)
    s = read()
    assert set(s) == TOP_KEYS and set(s["block"]) == BLOCK_KEYS
    assert (s["block"]["start"], s["block"]["end"] - s["block"]["start"], s["block"]["minutes"]) == (ANCHOR, 3000.0, 50)
    assert isinstance(s["block"]["start"], float)
    attention.route(tmp_path, "Synthetic report", "held", "report", at + timedelta(minutes=10), posture=None)
    (q,) = read()["queue"]
    assert set(q) == QUEUE_KEYS and q["at"] == ANCHOR + 600
    attention.stop_block(tmp_path, at + timedelta(minutes=5))
    attention.wind_down(tmp_path, at, force=True, posture=None)
    s = read()
    assert set(s) == TOP_KEYS | {"wind_down"} and set(s["resume"]) == RESUME_KEYS
    assert s["nudged"] == s["resume"]["night"] and s["block"] is None
    assert s["wind_down"] == {"started": ANCHOR, "by": "manual", "ended": None}
    attention.take_resume(tmp_path, at + timedelta(days=1))
    assert read()["wind_down"] == {"started": ANCHOR, "by": "manual", "ended": ANCHOR + 86400}


def test_no_schema_version_key_is_added(user, tmp_path):
    """Limitless pins the exact top-level key set; a version field would fail its golden file.
    The shape is versioned by the pinned key names, not by a field."""
    attention.start_block(tmp_path, 5, datetime.fromtimestamp(ANCHOR, timezone.utc))
    assert set(json.loads((tmp_path / "glide/attention.json").read_text())) == TOP_KEYS
