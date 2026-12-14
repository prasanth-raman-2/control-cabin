#!/usr/bin/env bash
# Builds the API fallback's private Python environment: litellm, hash-locked.
#
#   server/fallback/install.sh          install exactly what requirements.txt pins
#   server/fallback/install.sh --lock   re-resolve requirements.in into requirements.txt first
#
# The venv lives outside the repo (a deploy's rsync --delete would wipe it) at
# [fallback] python's directory, default ~/.local/share/claude-console/fallback-venv.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
venv="${CONSOLE_FALLBACK_VENV:-$HOME/.local/share/claude-console/fallback-venv}"

command -v uv >/dev/null || { echo "install.sh: uv is required (https://docs.astral.sh/uv/)" >&2; exit 1; }

if [[ "${1:-}" == "--lock" ]]; then
  uv pip compile "$here/requirements.in" --generate-hashes --python-version 3.12 \
    --no-header -o "$here/requirements.txt"
fi

[[ -x "$venv/bin/python" ]] || uv venv --python 3.12 "$venv"
# Wheels only (--no-build): building an sdist runs its code, and every file must
# match a hash in requirements.txt.
uv pip install --python "$venv/bin/python" --require-hashes --no-build -r "$here/requirements.txt"

# Both 2026 litellm compromises shipped files Python executes on every start
# (litellm_init.pth; cook.pth + sitecustomize.py). Look before running Python.
found="$(find "$venv" \( -name 'litellm_init.pth' -o -name 'cook.pth' -o -name 'cook.py' -o -name 'sitecustomize.py' \) -print)"
if [[ -n "$found" ]]; then
  echo "install.sh: known litellm malware files present — do NOT use this venv:" >&2
  echo "$found" >&2
  exit 1
fi

"$venv/bin/python" -I -c 'import importlib.metadata as m; print("litellm", m.version("litellm"))'
