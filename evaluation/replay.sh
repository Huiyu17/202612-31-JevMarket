#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
data=${1:?Usage: bash evaluation/replay.sh /absolute/path/to/archive}
work=$(mktemp -d)
trap 'rm -f "$work/events.json"; rmdir "$work"' EXIT
export PYTHONPATH="$PWD/evaluation/paper_src"
python evaluation/prepare.py "$data" > "$work/events.json"
python evaluation/refresh.py "$data" "$work/events.json"
python evaluation/evidence.py "$data" "$work/events.json"
python evaluation/windows.py "$work/events.json"
(cd frontend/workplace && node --import tsx ../../evaluation/replay.mjs "$work/events.json")
