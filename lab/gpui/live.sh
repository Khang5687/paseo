#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh).
# Our Electron app fetches its own update when it can: not while it is measured.
echo "127.0.0.1 github.com api.github.com" | sudo tee -a /etc/hosts > /dev/null
trap 'sudo sed -i "" "/github.com/d" /etc/hosts' EXIT
seed="$RUNNER_TEMP/seed.json"
run() { node lab/gpui/measure.mjs "$1" "$seed" "$OUT" "${2:-}"; }
rm -f "$OUT"/cal-* "$OUT"/p[0-9]*
export PICTURES=1
run calibrate || exit
export PICTURES=0
run plugin off
run calibrate || exit
run measure 1
export PICTURES=1
run plugin on
run extras
run pictures
