#!/usr/bin/env bash
# Input is an isolated smoke trace or a live stream of the same records.
set -euo pipefail
umask 077
mode=""
if [[ ${1:-} == --follow ]]; then
  mode=--follow
  shift
fi
if [[ $# -ne 2 || $2 != *.mp4 || -e $2 || -L $2 ]]; then
  echo "Usage: bash scripts/render-observation.sh [--follow] <session.ndjson | -> <new.mp4>" >&2
  exit 1
fi
if [[ $1 != - ]]; then exec < "$1"; fi
directory=$(mktemp -d)
trap 'rm -rf -- "$directory"' EXIT
xcrun swiftc -O -module-cache-path "$directory/cache" "$(dirname "$0")/render-observation.swift" -o "$directory/render"
"$directory/render" "$mode" | ffmpeg -nostdin -v error -f rawvideo -pix_fmt bgra -video_size 1280x720 \
  -framerate 20 -i pipe:0 -an -c:v libx264 -crf 17 -preset veryfast -pix_fmt yuv420p \
  -movflags +faststart -n "$directory/session.mp4"
# Publish only complete encodes, without replacing an existing recording.
cp -n "$directory/session.mp4" "$2"
