#!/usr/bin/env bash
# Starts the simulator and the seeded host, then measures.
set -uo pipefail
out=/tmp/out
xcrun simctl list runtimes
runtime=$(xcrun simctl list runtimes | grep '^iOS' | grep -v 'unavailable\|-iPhone' | tail -1 | awk '{print $NF}')
device=$(xcrun simctl create lab "iPhone 17" "$runtime" || xcrun simctl create lab "iPhone 16" "$runtime")
echo "$runtime $device"
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" -b | tail -3
node /tmp/lab/native/long-reply.mjs || exit 1
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/speed-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-all-errors http://127.0.0.1:6812/api/health
if ! node /tmp/lab/seed-app-speed.mjs --url http://127.0.0.1:6812 --projects /tmp/speed-projects \
  --world /tmp/world.json --client "$PWD/packages/client/dist/daemon-client.js"; then
  tail -40 "$out/daemon.log"
  exit 1
fi
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
cp /tmp/lab/native/ios/control.mjs packages/app/scripts/lab-control.mjs
node packages/app/scripts/lab-control.mjs "$out" "$ROUNDS" $names 2>&1 | tee "$out/control.log"
status=${PIPESTATUS[0]}
xcrun simctl spawn booted log show --last 5m --predicate 'process BEGINSWITH "Paseo"' 2> /dev/null | tail -400 > "$out/app.log"
cp ~/Library/Logs/DiagnosticReports/Paseo* "$out/" 2> /dev/null
exit "$status"
