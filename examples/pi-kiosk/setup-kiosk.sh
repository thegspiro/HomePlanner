#!/bin/sh
# ============================================================================
# HomePlanner wall kiosk for a Raspberry Pi (Raspberry Pi OS Bookworm, desktop)
# ============================================================================
# Installs a systemd USER unit that opens the wall full screen in Chromium on
# the Pi's Wayland desktop, and restarts it if it ever closes. The server runs
# elsewhere (Unraid); the Pi only shows the page. No voice hardware assumed.
#
# Usage:
#   sh setup-kiosk.sh --url http://192.168.1.50:7780/panel [--printer] [--no-blanking] [--autologin] [--dry-run]
#
#   --url URL       The wall page. Must be http(s)://HOST[:PORT]/panel[...].
#   --printer       Also install the print agent for a USB receipt printer, and
#                   add you to the `lp` group (sudo usermod) so it may write to it.
#   --no-blanking   Also turn off screen blanking (sudo raspi-config).
#   --autologin     Also boot straight to the desktop, logged in (sudo raspi-config).
#   --dry-run       Print every step; change nothing.
#
# Without --printer / --no-blanking / --autologin, nothing outside your home
# directory is touched. POSIX sh; run as the desktop user, not root.
# ============================================================================
set -eu

URL=''
DRY_RUN=0
NO_BLANKING=0
AUTOLOGIN=0
PRINTER=0

usage() {
  sed -n '9,18p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --url) [ "$#" -ge 2 ] || { echo "--url needs a value" >&2; exit 2; }; URL="$2"; shift 2 ;;
    --url=*) URL="${1#--url=}"; shift ;;
    --printer) PRINTER=1; shift ;;
    --no-blanking) NO_BLANKING=1; shift ;;
    --autologin) AUTOLOGIN=1; shift ;;
    --dry-run|-n) DRY_RUN=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ -z "$URL" ]; then
  echo "Missing --url (for example: --url http://192.168.1.50:7780/panel)" >&2
  exit 2
fi
# A plain address and nothing else: it is written into a systemd unit file.
# grep checks line by line, so a value carrying a line break is refused first.
if [ "$(printf '%s' "$URL" | wc -l)" -ne 0 ] || ! printf '%s\n' "$URL" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?/panel([?#][A-Za-z0-9=&_.-]*)?$'; then
  echo "Refusing --url '$URL': expected http(s)://HOST[:PORT]/panel with an optional ?query" >&2
  exit 2
fi
if [ "$(id -u)" -eq 0 ]; then
  echo "Run this as the desktop user, not root: the kiosk is that user's service." >&2
  exit 2
fi

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
UNIT_SRC="$SCRIPT_DIR/homeplanner-kiosk.service"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/homeplanner-kiosk.service"

say() { printf '== %s\n' "$*"; }
run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'; printf ' %s' "$@"; printf '\n'
  else
    "$@"
  fi
}

CHROMIUM=''
for candidate in chromium chromium-browser; do
  if command -v "$candidate" >/dev/null 2>&1; then CHROMIUM=$(command -v "$candidate"); break; fi
done
if [ -z "$CHROMIUM" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    CHROMIUM=/usr/bin/chromium
    say "Chromium not found; a real run would stop here (install: sudo apt install chromium)"
  else
    echo "Chromium not found. Install it first: sudo apt install chromium" >&2
    exit 1
  fi
fi

say "HomePlanner kiosk (dry-run=$DRY_RUN)"
say "Wall: $URL"
say "Browser: $CHROMIUM"

say "Step 1: write $UNIT"
run mkdir -p "$UNIT_DIR"
if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] fill @CHROMIUM@ and @WALL_URL@ in $UNIT_SRC -> $UNIT"
else
  # The URL passed the check above, so it holds no character sed treats specially except '&'.
  escaped_url=$(printf '%s' "$URL" | sed 's/[&|]/\\&/g')
  sed -e "/^ExecStart=/s|@CHROMIUM@|$CHROMIUM|" -e "/^Environment=HOMEPLANNER_WALL_URL=/s|@WALL_URL@|$escaped_url|" "$UNIT_SRC" > "$UNIT"
fi

say "Step 2: enable the kiosk for this user"
run systemctl --user daemon-reload
run systemctl --user enable homeplanner-kiosk.service

if [ "$PRINTER" -eq 1 ]; then
  # The server is the wall URL without its path: http(s)://HOST[:PORT].
  SERVER=$(printf '%s' "$URL" | sed 's|^\(https\{0,1\}://[^/]*\)/.*$|\1|')
  PRINT_UNIT="$UNIT_DIR/homeplanner-print.service"
  say "Step 2b: the print agent -> $SERVER (writes to /dev/usb/lp0)"
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] fill @AGENT@ and @SERVER@ in $SCRIPT_DIR/homeplanner-print.service -> $PRINT_UNIT"
  else
    sed -e "/^ExecStart=/s|@AGENT@|$SCRIPT_DIR/print-agent.sh|" -e "/^Environment=HOMEPLANNER_SERVER=/s|@SERVER@|$SERVER|" \
      "$SCRIPT_DIR/homeplanner-print.service" > "$PRINT_UNIT"
  fi
  run systemctl --user daemon-reload
  run systemctl --user enable homeplanner-print.service
  run sudo usermod -aG lp "$(id -un)"
  say "The lp group applies after you log out and in (or reboot)."
fi

if [ "$NO_BLANKING" -eq 1 ]; then
  say "Step 3: turn off screen blanking"
  run sudo raspi-config nonint do_blanking 1
fi
if [ "$AUTOLOGIN" -eq 1 ]; then
  say "Step 4: boot to the desktop, logged in"
  run sudo raspi-config nonint do_boot_behaviour B4
fi

say "Done. Start it now with: systemctl --user start homeplanner-kiosk.service"
say "Or reboot. Logs: journalctl --user -u homeplanner-kiosk.service -f"
