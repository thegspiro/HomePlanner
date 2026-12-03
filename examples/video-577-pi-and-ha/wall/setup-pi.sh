#!/usr/bin/env bash
# ============================================================================
# Optional Video 577 Reference Installer — Raspberry Pi 5 Kitchen Wall Kiosk
# ============================================================================
# NOTE: This hardware is 100% OPTIONAL. The Burrow runs on any computer, NAS,
# or Docker host and displays on any iPad, tablet, browser, or monitor.
#
# Use this script ONLY if you are replicating the exact Raspberry Pi 5 +
# Waveshare 27" Touchscreen + ReSpeaker 2-Mic Pi HAT v1.0 build from Video 577.
#
# Usage:
#   BURROW_WALL_URL="http://192.168.1.1:7780/panel?voice=1" bash setup-pi.sh
#   bash setup-pi.sh --dry-run
# ============================================================================

set -euo pipefail

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run|-n)
      DRY_RUN=1
      ;;
    --help|-h)
      echo "Usage: [BURROW_WALL_URL=http://...] bash setup-pi.sh [--dry-run]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BURROW_WALL_URL="${BURROW_WALL_URL:-http://192.168.1.1:7780/panel?voice=1}"
BOOT_CONFIG="${BOOT_CONFIG:-/boot/firmware/config.txt}"
USER_BIN="$HOME/.local/bin"
USER_SYSTEMD="$HOME/.config/systemd/user"

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] %s\n' "$*"
  else
    eval "$@"
  fi
}

echo "== The Burrow · Optional Video 577 Pi 5 Kiosk Setup (dry-run=$DRY_RUN)"
echo "== Target Wall URL: $BURROW_WALL_URL"

# 1. Enable wm8960-soundcard DTOverlay for Keyestudio ReSpeaker 2-Mic Pi HAT v1.0
echo "== Step 1: Checking ReSpeaker 2-Mic HAT overlay in $BOOT_CONFIG"
if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] Ensure 'dtoverlay=wm8960-soundcard' and 'dtparam=i2s=on' in $BOOT_CONFIG"
else
  if [ -f "$BOOT_CONFIG" ] && ! grep -q '^dtoverlay=wm8960-soundcard' "$BOOT_CONFIG"; then
    printf '\n# ReSpeaker 2-Mic Pi HAT v1.0\ndtparam=i2s=on\ndtoverlay=wm8960-soundcard\n' | sudo tee -a "$BOOT_CONFIG" >/dev/null
    echo "Added dtoverlay=wm8960-soundcard to $BOOT_CONFIG (reboot required after setup)"
  fi
fi

# 2. Install PipeWire routing helper and systemd user unit
echo "== Step 2: Installing PipeWire routing script and Chromium Wayland kiosk unit"
run "mkdir -p \"$USER_BIN\" \"$USER_SYSTEMD\""
run "cp \"$SCRIPT_DIR/pipewire-wall.sh\" \"$USER_BIN/pipewire-wall.sh\""
run "chmod +x \"$USER_BIN/pipewire-wall.sh\""
run "cp \"$SCRIPT_DIR/lva_launch.py\" \"$USER_BIN/lva_launch.py\""

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] Write $USER_SYSTEMD/burrow-kiosk.service with BURROW_WALL_URL=$BURROW_WALL_URL"
else
  sed "s|Environment=BURROW_WALL_URL=.*|Environment=BURROW_WALL_URL=$BURROW_WALL_URL|" \
    "$SCRIPT_DIR/kiosk.service" > "$USER_SYSTEMD/burrow-kiosk.service"
  systemctl --user daemon-reload
  systemctl --user enable burrow-kiosk.service
fi

echo "== Setup complete."
