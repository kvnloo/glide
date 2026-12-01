"""The Hermes subplugin's shared frontend modules stay presentation-only.

``glide/frontend/*.ts`` ships inside the ``glide`` subplugin package, but nothing in the Python plugin
executes it: the Tern frontend (``frontend/``) compiles it into ``frontend/dist/entry.js``. Code that
spawns host processes belongs in the Tern frontend package that actually runs it, so the subplugin's
install scan reflects what the subplugin does. The three existing adapters below are grandfathered
(follow-up: move them too); a new one goes under ``frontend/src/`` instead.
"""
from __future__ import annotations

import re
from pathlib import Path

GLIDE = Path(__file__).resolve().parents[1]
SHARED = GLIDE / "frontend"
TERN_FRONTEND = GLIDE.parent / "frontend"
PROCESS = re.compile(r"""['"]node:child_process['"]""")
# paplay playback; `tern browser|focus` panes; the template applier's host call
GRANDFATHERED = {"councilSpeech.ts", "taste.ts", "templates.ts"}


def _sources() -> list[Path]:
    return sorted(p for p in SHARED.rglob("*") if p.suffix in {".ts", ".tsx", ".mts", ".mjs", ".js"})


def test_no_new_process_spawning_module_in_shared_frontend():
    spawning = {p.name for p in _sources() if PROCESS.search(p.read_text(encoding="utf-8"))}
    assert spawning <= GRANDFATHERED, f"move host-process code to frontend/src/: {sorted(spawning - GRANDFATHERED)}"


def test_studio_bridge_lives_in_the_tern_frontend():
    assert not any(p.name.startswith("studio") for p in _sources())
    if TERN_FRONTEND.is_dir():  # absent when the subplugin is installed on its own
        bridge = TERN_FRONTEND / "src" / "studio"
        assert {p.name for p in bridge.glob("*.ts")} == {"studio.ts", "studioRuntime.ts", "studioCommand.ts"}
