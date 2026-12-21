#!/usr/bin/env bash
# The wall's own Google key: let the kitchen wall add events to the family calendar
# (F7, calendar write plan v3 sections 3 and 19).
#
# Run on the Burrow host, as root:   sudo bash ~/burrow/tools/calendar-write/wall-key.sh
#
# First mint the key on a workstation, by hand, signed in as the WALL's Google account:
#   bun tools/calendar-auth.ts --wall --calendar <the family calendar id>
# It must print the scope .../calendar.events and a role that writes.
#
# This asks for that refresh token without showing it and for the wall account's
# address, and writes them to a root-only environment file the burrow service
# reads through its own drop-in (`calendar-wall.conf`), so `systemctl show burrow`
# never prints the key. The family's `calendar.conf` is never touched. The server
# checks the key's grant (exactly calendar.events) and the account's role on every
# refresh, and switches adding off on anything else. This restarts nothing; it
# prints the one line that does. `wall-off.sh` beside it undoes all of this.

set -euo pipefail
umask 077
export LC_ALL=C

ENV_FILE="${BURROW_WALL_ENV_FILE:-/etc/burrow/calendar-wall.env}"
DROPIN="${BURROW_WALL_DROPIN:-/etc/systemd/system/burrow.service.d/calendar-wall.conf}"

say() { printf '%s\n' "$*"; }
refuse() { say "REFUSED: $*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || refuse "run this as root: sudo bash ~/burrow/tools/calendar-write/wall-key.sh"

if [ -t 0 ]; then printf "The wall's refresh token (it will not show as you type or paste): " >&2; fi
TOKEN=""
IFS= read -r -s TOKEN || true
if [ -t 0 ]; then printf '\n' >&2; fi
[ -n "$TOKEN" ] || refuse "no token given"
case "$TOKEN" in
  *[!A-Za-z0-9._/-]*) refuse "that does not look like a Google refresh token (letters, digits and ._/- only)" ;;
esac
[ "${#TOKEN}" -ge 20 ] || refuse "that is too short to be a Google refresh token"

if [ -t 0 ]; then printf "The wall's Google account address: " >&2; fi
ACCOUNT=""
IFS= read -r ACCOUNT || true
case "$ACCOUNT" in
  ?*@?*.?*) ;;
  *) refuse "that does not look like an email address" ;;
esac
case "$ACCOUNT" in
  *[!A-Za-z0-9._%+@-]*) refuse "that address has a character the setting cannot carry" ;;
esac

mkdir -p "$(dirname "$ENV_FILE")" "$(dirname "$DROPIN")"

TMP_ENV="$(mktemp "$(dirname "$ENV_FILE")/.calendar-wall.env.XXXXXX")"
trap 'rm -f "$TMP_ENV"' EXIT
{
  printf 'HOUSE_CALENDAR_WRITE_TOKEN=%s\n' "$TOKEN"
  printf 'HOUSE_CALENDAR_WRITE_ACCOUNT=%s\n' "$ACCOUNT"
} > "$TMP_ENV"
chmod 0600 "$TMP_ENV"
chown root:root "$TMP_ENV"
mv -f "$TMP_ENV" "$ENV_FILE"
TOKEN=""

TMP_DROP="$(mktemp "$(dirname "$DROPIN")/.calendar-wall.conf.XXXXXX")"
printf '[Service]\nEnvironmentFile=%s\n' "$ENV_FILE" > "$TMP_DROP"
chmod 0644 "$TMP_DROP"
chown root:root "$TMP_DROP"
mv -f "$TMP_DROP" "$DROPIN"

say "The wall's key is saved to $ENV_FILE (root only)."
say "Drop-in written: $DROPIN"
say "Now run this one line:"
say "  sudo systemctl daemon-reload && sudo systemctl restart burrow"
say "Then the parents' hub on a phone shows the wall's Google account; adding stays off if the parents' switch is off, or resumes if a parent already turned it on."
