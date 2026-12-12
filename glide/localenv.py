"""Tiny stdlib loader for the gitignored ``.env.local`` (machine-specific paths, hosts, ports).

Looks in the repo/plugin root (the parent of this package) and in ``$GLIDE_ENV_FILE`` if set. Real environment
variables always win; the file only fills keys that are unset. Lines are ``KEY=value`` (``export`` prefix, quotes and
``#`` comments allowed).
"""
from __future__ import annotations

import os
from pathlib import Path

_LOADED = False


def _parse(text: str) -> dict:
    out = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, eq, value = line.removeprefix("export ").partition("=")
        key, value = key.strip(), value.strip()
        if not eq or not key.replace("_", "").isalnum():
            continue
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        out[key] = value
    return out


def load() -> None:
    """Fill unset environment keys from .env.local once per process."""
    global _LOADED
    if _LOADED:
        return
    _LOADED = True
    files = [Path(__file__).resolve().parent.parent / ".env.local"]
    if os.environ.get("GLIDE_ENV_FILE"):
        files.append(Path(os.environ["GLIDE_ENV_FILE"]).expanduser())
    for f in files:
        try:
            values = _parse(f.read_text(encoding="utf-8"))
        except OSError:
            continue
        for key, value in values.items():
            os.environ.setdefault(key, value)


def get(key: str, default: str) -> str:
    load()
    return os.environ.get(key) or default
