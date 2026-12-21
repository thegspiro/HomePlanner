#!/usr/bin/env bash
# Take the kitchen wall back to read-only (ISC-145,
# calendar write plan v3 section 14). One command, no code change.
#
# Run on the Burrow host, as root:   sudo bash ~/burrow/tools/calendar-write/wall-off.sh
#
# It removes the wall's key (`/etc/burrow/calendar-wall.env`) and its drop-in
# (`calendar-wall.conf`), reloads systemd and restarts burrow, then checks that
# the running service no longer holds the key. With no wall key the server never
# calls Google to write; the family and work feeds keep reading with their own
# keys, which this never touches. To also end the grant at Google: sign in as the
# wall account, myaccount.google.com → Security → Your connections to third-party
# apps → the Burrow → Remove access.

set -euo pipefail
export LC_ALL=C

ENV_FILE="${BURROW_WALL_ENV_FILE:-/etc/burrow/calendar-wall.env}"
DROPIN="${BURROW_WALL_DROPIN:-/etc/systemd/system/burrow.service.d/calendar-wall.conf}"

say() { printf '%s\n' "$*"; }
refuse() { say "REFUSED: $*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || refuse "run this as root: sudo bash ~/burrow/tools/calendar-write/wall-off.sh"
case "$(basename "$DROPIN")" in
  calendar-wall.conf) ;;
  *) refuse "the drop-in to remove must be calendar-wall.conf, never the family's calendar.conf" ;;
esac
case "$(basename "$ENV_FILE")" in
  calendar-wall.env) ;;
  *) refuse "the key file to remove must be calendar-wall.env, never another environment file" ;;
esac

rm -f "$DROPIN" "$ENV_FILE"
systemctl daemon-reload
systemctl restart burrow

# The proof: the unit names neither file, and the running process holds no wall key.
# Avoid a quiet-grep pipeline under `set -o pipefail`: early close can trigger SIGPIPE on large env output.
SHOW_WALL="$(systemctl show burrow -p DropInPaths -p EnvironmentFiles)"
case "$SHOW_WALL" in
  *calendar-wall*) refuse "burrow still names a calendar-wall file; look at: systemctl cat burrow" ;;
esac
PID="$(systemctl show burrow -p MainPID --value)"
if [ -n "$PID" ] && [ "$PID" != "0" ] && [ -r "/proc/$PID/environ" ]; then
  if tr '\0' '\n' < "/proc/$PID/environ" | grep -e '^HOUSE_CALENDAR_WRITE_TOKEN=' -e '^BURROW_CAL_WALL_REFRESH_TOKEN=' >/dev/null; then
    refuse "the running burrow still holds the wall's key; look at: systemctl cat burrow"
  fi
else
  refuse "burrow is not running after the restart, so the check could not be made; look at: systemctl status burrow"
fi
say "The wall can no longer write; reading is unchanged."
