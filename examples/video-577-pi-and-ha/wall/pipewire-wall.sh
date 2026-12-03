#!/usr/bin/env bash
# PipeWire audio routing for the optional Video 577 Raspberry Pi 5 wall build.
#
# Sets the HDMI monitor speaker as default output (sink) and the ReSpeaker
# 2-Mic Pi HAT (wm8960-soundcard) as default input (source).
#
# Override substring matchers via environment variables if your devices use
# different PipeWire node descriptions:
#   WALL_AUDIO_SINK_MATCH="HDMI"
#   WALL_AUDIO_SOURCE_MATCH="wm8960"

set -euo pipefail

SINK_MATCH="${WALL_AUDIO_SINK_MATCH:-HDMI}"
SOURCE_MATCH="${WALL_AUDIO_SOURCE_MATCH:-wm8960}"
SINK_VOLUME="${WALL_AUDIO_SINK_VOLUME:-0.85}"
SOURCE_VOLUME="${WALL_AUDIO_SOURCE_VOLUME:-1.0}"

if ! command -v wpctl >/dev/null 2>&1; then
  echo "pipewire-wall: wpctl not found (install wireplumber)" >&2
  exit 1
fi

STATUS="$(wpctl status)"

SINK_ID="$(printf '%s\n' "$STATUS" | awk '/Sinks:/,/Sources:/' | grep -i "$SINK_MATCH" | head -n1 | sed -E 's/^[^0-9]*([0-9]+)\..*/\1/' || true)"
SOURCE_ID="$(printf '%s\n' "$STATUS" | awk '/Sources:/,/Filters:/' | grep -i "$SOURCE_MATCH" | head -n1 | sed -E 's/^[^0-9]*([0-9]+)\..*/\1/' || true)"

if [ -n "$SINK_ID" ]; then
  wpctl set-default "$SINK_ID"
  wpctl set-volume "$SINK_ID" "$SINK_VOLUME"
  wpctl set-mute "$SINK_ID" 0
  echo "pipewire-wall: default sink -> $SINK_ID ($SINK_MATCH) @ $SINK_VOLUME"
else
  echo "pipewire-wall: warning: no sink matching '$SINK_MATCH' found" >&2
fi

if [ -n "$SOURCE_ID" ]; then
  wpctl set-default "$SOURCE_ID"
  wpctl set-volume "$SOURCE_ID" "$SOURCE_VOLUME"
  wpctl set-mute "$SOURCE_ID" 0
  echo "pipewire-wall: default source -> $SOURCE_ID ($SOURCE_MATCH) @ $SOURCE_VOLUME"
else
  echo "pipewire-wall: warning: no source matching '$SOURCE_MATCH' found" >&2
fi
