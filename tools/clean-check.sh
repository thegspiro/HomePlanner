#!/usr/bin/env bash
# Burrow clean check: pre-deploy verification in a fresh worktree.
#
# Run before every deploy:   tools/clean-check.sh [commit]   (default origin/main)
#
# Tests a FRESH detached checkout of exactly that commit, not your working
# folder, so a file that was never committed or a package missing from the
# lockfile fails here instead of on the server. Runs:
# frozen install, type-check, verify-custom, tests, build. Exit 0 = safe to deploy.

set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
git fetch --quiet origin main 2>/dev/null || true
REF="${1:-HEAD}"
SHA="$(git rev-parse --verify --quiet "$REF^{commit}")" || { echo "clean-check: unknown commit $REF" >&2; exit 2; }

DIR="$(mktemp -d "${TMPDIR:-/tmp}/burrow-clean-check.XXXXXX")"
cleanup() { git -C "$ROOT" worktree remove --force "$DIR" >/dev/null 2>&1 || rm -rf "$DIR"; git -C "$ROOT" worktree prune; }
trap cleanup EXIT
trap 'exit 130' INT TERM HUP   # bash 3.2 skips the EXIT trap when Ctrl-C kills a child

git worktree add --quiet --detach "$DIR" "$SHA"
cd "$DIR"
echo "== clean check ${SHA:0:10} in $DIR"

echo "== install (frozen lockfile)"; bun install --frozen-lockfile
echo "== type-check";                 bunx tsc --noEmit
echo "== verify-custom";              bun tools/verify-custom.ts
mkdir -p var   # untracked runtime dir; a fresh checkout lacks it
JUNIT="$DIR/var/clean-check-junit.xml"
echo "== tests";                      bun test --reporter=junit --reporter-outfile="$JUNIT"
echo "== build";                      bun run build

echo "CLEAN CHECK PASSED ${SHA:0:10}"
echo "clean-check PASSED on $SHA"
