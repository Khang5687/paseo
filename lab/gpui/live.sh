#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh).
export PICTURES=1
# Our Electron app fetches its own update when it can: not while it is measured.
echo "127.0.0.1 github.com api.github.com" | sudo tee -a /etc/hosts > /dev/null
trap 'sudo sed -i "" "/github.com/d" /etc/hosts' EXIT
seed="$RUNNER_TEMP/seed.json"
rm -f "$OUT"/cal-* "$OUT"/p[0-9]*
node lab/gpui/measure.mjs calibrate "$seed" "$OUT" || exit
node lab/gpui/measure.mjs pictures "$seed" "$OUT"
node lab/gpui/measure.mjs telex "$seed" "$OUT"
node lab/gpui/measure.mjs extras "$seed" "$OUT"
