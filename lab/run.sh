#!/usr/bin/env bash
# Starts the emulator and a host with a few chats, then sends by finger.
set -uo pipefail
source /tmp/lab/emulator.sh
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/lab-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
export CLIENT=$PWD/packages/client/dist/daemon-client.js
node /tmp/lab/seed.mjs "$CLIENT" $names || exit 1
cp /tmp/lab/control.mjs packages/app/scripts/lab-control.mjs
cp /tmp/lab/phone.mjs packages/app/scripts/phone.mjs
timeout 4500 node packages/app/scripts/lab-control.mjs $names 2>&1 | tee "$out/control.log"
status=${PIPESTATUS[0]}
adb logcat -d -t 2000 > "$out/logcat.txt"
exit "$status"
