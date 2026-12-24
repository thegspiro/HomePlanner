#!/bin/sh
# ============================================================================
# HomePlanner nightly auto-update (runs on the Docker host, not in the container)
# ============================================================================
# Checks whether the branch this checkout tracks (normally origin/main) has new
# commits. If it has, in this order:
#   1. takes a verified SQLite snapshot inside the running container, into the
#      data volume (/app/var/backups, the newest 14 kept);
#   2. fast-forwards the checkout (never merges, never discards local work);
#   3. rebuilds the image and recreates the container (docker compose);
#   4. waits for the server to answer /healthz.
# If the snapshot fails, or the stack is not running, nothing changes. If the
# build fails, the checkout goes back to where it was and the old container
# keeps running, so the next night tries again. A run stopped after the code
# moved but before the container was recreated leaves a pending mark in .git,
# and the next run finishes that deploy. So does code pulled by hand and never
# rebuilt: a commit this script has not deployed itself is deployed once, even
# when the checkout already has it. If the new server does not answer,
# that is reported and left for a person: its migrations may already have run,
# so the old code is not put back automatically.
#
# Usage:
#   sh tools/auto-update.sh [--dir PATH] [--dry-run]
#
#   --dir PATH  The HomePlanner checkout (default: the one this script is in).
#   --dry-run   Report whether an update is waiting; change nothing.
#
# Exit 0: up to date, or updated and answering. 1: refused or failed. 2: bad usage.
# POSIX sh; needs git and docker compose. HOMEPLANNER_UPDATE_WAIT: seconds to
# wait for /healthz after the restart (default 90).
# ============================================================================
set -u

DIR=''
DRY=0
WAIT="${HOMEPLANNER_UPDATE_WAIT:-90}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir) [ "$#" -ge 2 ] || { echo "--dir needs a value" >&2; exit 2; }; DIR="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --help|-h) sed -n '/^# Usage:/,/^# wait for/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

case "$WAIT" in ''|*[!0-9]*) echo "HOMEPLANNER_UPDATE_WAIT must be whole seconds" >&2; exit 2 ;; esac

if [ -z "$DIR" ]; then
  DIR=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd) || exit 2
fi
cd -- "$DIR" 2>/dev/null || { echo "No such folder: $DIR" >&2; exit 2; }
if [ ! -f docker-compose.yml ] || ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Refusing --dir '$DIR': expected a HomePlanner git checkout with docker-compose.yml" >&2
  exit 2
fi

log() { printf '%s auto-update: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
fail() { log "$*" >&2; exit 1; }

command -v git >/dev/null 2>&1 || fail "git is needed on the host"
command -v docker >/dev/null 2>&1 || fail "docker is needed on the host"
docker compose version >/dev/null 2>&1 || fail "docker compose is needed on the host"

# One run at a time: cron and a person running it by hand must not interleave.
GITDIR=$(git rev-parse --absolute-git-dir) || fail "cannot find the .git folder"
LOCK="$GITDIR/homeplanner-update.lock"
mkdir "$LOCK" 2>/dev/null || fail "another update is already running (remove $LOCK if it is not)"
trap 'rmdir "$LOCK" 2>/dev/null' EXIT
# Written before the code moves, removed once the new container is up: while it
# exists the running container may be older than the checkout.
PENDING="$GITDIR/homeplanner-update.pending"
# The commit this script last put into a running container.
DEPLOYED="$GITDIR/homeplanner-update.deployed"
trap 'exit 130' INT TERM HUP

UPSTREAM=$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null) \
  || fail "this branch tracks no remote branch; check out main"
REMOTE=${UPSTREAM%%/*}
BRANCH=${UPSTREAM#*/}

git fetch --quiet "$REMOTE" "$BRANCH" || fail "could not reach $REMOTE to check for updates"

OLD=$(git rev-parse HEAD)
NEW=$(git rev-parse '@{u}')
short() { printf '%.7s' "$1"; }

WAS_PENDING=0
[ -f "$PENDING" ] && WAS_PENDING=1
HERE=0
[ -f "$DEPLOYED" ] && [ "$(cat "$DEPLOYED")" = "$OLD" ] && HERE=1

if [ "$OLD" = "$NEW" ] && [ "$WAS_PENDING" -eq 0 ] && [ "$HERE" -eq 1 ]; then
  log "already up to date at $(short "$OLD")"
  exit 0
fi
if [ "$OLD" != "$NEW" ] && ! git merge-base --is-ancestor "$OLD" "$NEW"; then
  fail "this checkout has commits $UPSTREAM does not, so it cannot fast-forward; left as it is"
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  fail "this checkout has local changes to tracked files (git status); left as it is"
fi

if [ "$OLD" = "$NEW" ] && [ "$WAS_PENDING" -eq 0 ]; then
  log "the checkout is at $(short "$NEW"), but this script has not deployed it, so the container may be older; rebuilding it"
elif [ "$OLD" = "$NEW" ]; then
  log "the last update (to $(short "$NEW")) stopped before the container was recreated; finishing it"
else
  COUNT=$(git rev-list --count "$OLD..$NEW")
  log "$COUNT new commit(s) on $UPSTREAM: $(short "$OLD") -> $(short "$NEW")"
fi
if [ "$DRY" -eq 1 ]; then
  [ "$OLD" = "$NEW" ] || git log --oneline "$OLD..$NEW"
  log "dry run: nothing changed"
  exit 0
fi

if [ -z "$(docker compose ps --status running --quiet burrow 2>/dev/null)" ]; then
  fail "the burrow container is not running; start it (docker compose up -d) before updating"
fi

log "taking a snapshot into the data volume (/app/var/backups)"
docker compose exec -T -e BURROW_BACKUP=/app/var/backups burrow bun run snapshot \
  || fail "snapshot failed; nothing was updated"

printf '%s\n' "$NEW" > "$PENDING" || fail "cannot write $PENDING; nothing was updated"
# --no-overwrite-ignore: a household's ignored files (local/overlay/, .env) are
# never replaced by a file main starts tracking; the fast-forward is refused.
if ! git merge --quiet --ff-only --no-overwrite-ignore "$NEW"; then
  [ "$WAS_PENDING" -eq 1 ] || rm -f "$PENDING"
  fail "fast-forward to $(short "$NEW") failed (an ignored local file may be in the way); nothing was updated"
fi

log "building the new image"
if ! docker compose build; then
  if [ "$OLD" != "$NEW" ]; then
    git reset --quiet --keep "$OLD" || fail "build failed, and putting the checkout back to $(short "$OLD") failed too"
    # Back where the running container was built from, unless an earlier deploy was already unfinished.
    [ "$WAS_PENDING" -eq 1 ] || rm -f "$PENDING"
  fi
  fail "build failed; the checkout is at $(short "$(git rev-parse HEAD)") and the old container is still running"
fi

log "restarting the container"
docker compose up -d \
  || fail "docker compose up -d failed at $(short "$NEW"); the next run tries again, or run it by hand. The pre-update snapshot is in /app/var/backups"
rm -f "$PENDING"
printf '%s\n' "$NEW" > "$DEPLOYED" || log "could not write $DEPLOYED; the next run will rebuild $(short "$NEW") again"

log "waiting up to ${WAIT}s for the server to answer"
# Over loopback, but with BURROW_ALLOWED_HOSTS set the server refuses the name
# 127.0.0.1 (421), so the probe sends the first allowed name as its Host.
START=$(date +%s)
while :; do
  if docker compose exec -T burrow bun -e \
    'const host = (process.env.BURROW_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).find(Boolean);
     const r = await fetch(`http://127.0.0.1:${process.env.BURROW_PORT ?? 7780}/healthz`, host ? { headers: { host } } : {});
     process.exit(r.ok ? 0 : 1)' \
    >/dev/null 2>&1; then
    log "updated to $(short "$NEW") and answering"
    exit 0
  fi
  [ $(( $(date +%s) - START )) -ge "$WAIT" ] && break
  sleep 3
done
fail "the server did not answer after the update to $(short "$NEW"). See: docker compose logs burrow. The pre-update snapshot is in /app/var/backups"
