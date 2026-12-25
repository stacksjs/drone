#!/usr/bin/env bash
set -euo pipefail

# Extract the five PX4 X500 bench topics from a private .ulg log using pyulog
# and run `./buddy x500:check` on the extracted folder in one step.

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  printf 'Usage: ./scripts/extract-x500-ulog.sh <bench.ulg> <new-output-folder> [--pm02]\n' >&2
  exit 1
fi

ULOG_PATH="$1"
OUT_DIR="$2"
EXTRA_FLAG="${3:-}"

if [ -n "$EXTRA_FLAG" ] && [ "$EXTRA_FLAG" != "--pm02" ]; then
  printf 'Error: Unknown flag: %s (expected --pm02)\n' "$EXTRA_FLAG" >&2
  exit 1
fi

[ -f "$ULOG_PATH" ] || { printf 'Error: ULog file not found: %s\n' "$ULOG_PATH" >&2; exit 1; }
[ ! -e "$OUT_DIR" ] && [ ! -L "$OUT_DIR" ] || { printf 'Error: Output directory already exists or is a symlink: %s\n' "$OUT_DIR" >&2; exit 1; }
command -v ulog2csv >/dev/null 2>&1 || {
  printf 'Error: ulog2csv is not installed. Install pyulog (pipx install pyulog or python3 -m pip install --user pyulog).\n' >&2
  exit 1
}

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ULOG_ABS="$(cd -- "$(dirname -- "$ULOG_PATH")" && pwd)/$(basename -- "$ULOG_PATH")"

EXTRACTED_OK=0
OUT_DIR_CREATED=""
cleanup_out_dir() {
  if [ "$EXTRACTED_OK" -eq 0 ] && [ -n "$OUT_DIR_CREATED" ]; then
    rm -rf -- "$OUT_DIR_CREATED"
  fi
}
trap cleanup_out_dir EXIT

mkdir -m 700 -p -- "$OUT_DIR"
OUT_DIR="$(cd -- "$OUT_DIR" && pwd)"
OUT_DIR_CREATED="$OUT_DIR"
printf 'Extracting X500 bench topics from %s into %s...\n' "$ULOG_ABS" "$OUT_DIR"
ulog2csv -m sensors_status_imu,sensor_mag,battery_status,vehicle_local_position,vehicle_gps_position -o "$OUT_DIR" -- "$ULOG_ABS"
EXTRACTED_OK=1

printf '\nRunning unified X500 bench check...\n'
cd -- "$REPO_ROOT"
if [ "$EXTRA_FLAG" = "--pm02" ]; then
  ./buddy x500:check "$OUT_DIR" --pm02
else
  ./buddy x500:check "$OUT_DIR"
fi
