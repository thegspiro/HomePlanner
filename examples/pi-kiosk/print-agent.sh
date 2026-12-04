#!/bin/sh
# ============================================================================
# HomePlanner print agent: the wall Pi's half of the daily printout
# ============================================================================
# Every HOMEPLANNER_PRINT_EVERY seconds (default 15), while the printer is
# plugged in, asks the server for the next sheet (POST /api/panel/print/claim),
# writes it to the printer, and reports it printed (POST .../<job>/done). A
# sheet is reported only after it reached the printer; one that never is gets
# offered again by the server after two minutes. While the printer is off or
# unplugged nothing is claimed, so the day's sheet waits on the server.
#
# Usage:
#   sh print-agent.sh --server http://192.168.1.50:7780 [--device /dev/usb/lp0] [--once]
#
#   --server URL   The HomePlanner server: http(s)://HOST[:PORT], nothing after.
#   --device PATH  The printer (default /dev/usb/lp0, the USB printer driver).
#   --once         One pass, then exit (for testing); exit 0 if nothing failed.
#
# POSIX sh; needs curl. The Pi must be in BURROW_WALL_NETS on the server.
# Run as a user in the `lp` group (setup-kiosk.sh --printer does both).
# ============================================================================
set -u

SERVER=''
DEVICE='/dev/usb/lp0'
ONCE=0
EVERY="${HOMEPLANNER_PRINT_EVERY:-15}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --server) [ "$#" -ge 2 ] || { echo "--server needs a value" >&2; exit 2; }; SERVER="$2"; shift 2 ;;
    --device) [ "$#" -ge 2 ] || { echo "--device needs a value" >&2; exit 2; }; DEVICE="$2"; shift 2 ;;
    --once) ONCE=1; shift ;;
    --help|-h) sed -n '12,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

single_line() { [ "$(printf '%s' "$1" | wc -l)" -eq 0 ]; }

if [ -z "$SERVER" ] || ! single_line "$SERVER" \
  || ! printf '%s\n' "$SERVER" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'; then
  echo "Refusing --server '$SERVER': expected http(s)://HOST[:PORT]" >&2
  exit 2
fi
case "$EVERY" in ''|*[!0-9]*) echo "HOMEPLANNER_PRINT_EVERY must be whole seconds" >&2; exit 2 ;; esac
command -v curl >/dev/null 2>&1 || { echo "curl is needed: sudo apt install curl" >&2; exit 1; }

WORK=$(mktemp -d) || exit 1
trap 'rm -rf "$WORK"' EXIT INT TERM

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

# One pass. Returns 0 when there was nothing to do or a sheet printed, 1 on a failure.
pass() {
  if [ ! -w "$DEVICE" ]; then
    return 0
  fi
  rm -f "$WORK/sheet" "$WORK/headers"
  status=$(curl -sS --max-time 30 -X POST -D "$WORK/headers" -o "$WORK/sheet" -w '%{http_code}' \
    "$SERVER/api/panel/print/claim") || { log "server unreachable"; return 1; }
  case "$status" in
    204) return 0 ;;
    200) ;;
    *) log "claim refused: HTTP $status"; return 1 ;;
  esac
  job=$(tr -d '\r' < "$WORK/headers" | sed -n 's/^[Xx]-[Pp]rint-[Jj]ob: *//p' | head -n 1)
  if ! single_line "$job" || ! printf '%s\n' "$job" | grep -Eq '^[A-Za-z0-9_-]{1,64}$'; then
    log "claim had no usable job id"
    return 1
  fi
  if ! cat "$WORK/sheet" > "$DEVICE"; then
    log "could not write job $job to $DEVICE; the server will offer it again"
    return 1
  fi
  done_status=$(curl -sS --max-time 30 -X POST -o /dev/null -w '%{http_code}' "$SERVER/api/panel/print/$job/done") \
    || { log "printed $job, but could not report it"; return 1; }
  if [ "$done_status" != 200 ]; then
    log "printed $job, but the server answered HTTP $done_status"
    return 1
  fi
  log "printed $job"
  return 0
}

if [ "$ONCE" -eq 1 ]; then
  pass
  exit $?
fi

log "print agent: $SERVER -> $DEVICE every ${EVERY}s"
while :; do
  pass || :
  sleep "$EVERY"
done
