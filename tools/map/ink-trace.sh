#!/usr/bin/env bash
# Traces the painted floor plans into flat etched ink for the kitchen wall's Map (run ISA burrow-wall-map ISC-17).
# Every wall stays where the painting has it; outside the house stays clear (the painting's own alpha).
# usage: tools/map/ink-trace.sh   (needs ImageMagick 7 `magick`; writes client/public/map/ink-f1.webp, ink-f2.webp)
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
for f in 1 2; do
  src="client/public/map/flat-f$f.webp"
  magick "$src" -background white -alpha remove -colorspace gray \( +clone -negate -blur 0x2.2 \) -compose color-dodge -composite \
    -level 55%,98% -negate -level 30%,85% -gamma 0.8 "$tmp/line.png"
  magick "$src" -alpha extract "$tmp/house.png"
  magick "$tmp/line.png" "$tmp/house.png" -compose multiply -composite "$tmp/alpha.png"
  magick -size 2048x2048 xc:'#3a2213' "$tmp/alpha.png" -alpha off -compose copy-opacity -composite "$tmp/ink.png"
  magick "$tmp/ink.png" -quality 82 -define webp:alpha-quality=80 "client/public/map/ink-f$f.webp"
done
echo "wrote client/public/map/ink-f1.webp and ink-f2.webp"
