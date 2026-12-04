"""Forward-compatibility control for the interim Hermes version gate.

Removing the two aliases exposes real feature failures if plugin code is called
directly. The interim fix must refuse unsupported hosts before reaching it.
"""
import importlib
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

manifest_api = pytest.importorskip("hermes_cli.plugins_manifest")
yaml = pytest.importorskip("hermes_yaml")
from hermes_tern_plugin import dictation, gateway_operations

ROOT = Path(__file__).resolve().parents[1]
ALIASES = ("tools.mcp_tool_common", "tools.voice_mode")


@pytest.fixture
def no_aliases(monkeypatch):
    for name in ALIASES:
        monkeypatch.setitem(sys.modules, name, None)
        with pytest.raises(ModuleNotFoundError, match=name):
            importlib.import_module(name)


def test_removing_aliases_breaks_direct_feature_calls(no_aliases, monkeypatch, capsys):
    # Synthetic inventory isolates the enabled predicate from profile I/O.
    monkeypatch.setattr(gateway_operations, "_servers", lambda: {"demo": {"enabled": False}})
    request = SimpleNamespace(session_id="test", profile="test", assert_attached=lambda: None)
    report = gateway_operations.report(request, {"session_id": "test", "view": "mcp-list"})
    assert report["state"] == "unavailable"
    assert report["rows"] == []

    dictation.main(["--check"])
    result = json.loads(capsys.readouterr().out)
    assert "tools.voice_mode" in result["error"]


@pytest.mark.parametrize(("version", "accepted"), [
    ("0.22.9", False), ("0.23.0", True), ("0.23.5", True), ("0.23.6", False),
    ("0.26.0", False), ("0.27.0", False), ("0.27.0-rc1", False),
])
def test_interim_manifest_gate(no_aliases, monkeypatch, version, accepted):
    manifest = yaml.safe_load((ROOT / "plugin.yaml").read_text(encoding="utf-8"))
    monkeypatch.setattr(manifest_api, "running_hermes_version", lambda: version)
    assert (manifest_api.requires_hermes_error(manifest) is None) is accepted
