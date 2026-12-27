#!/usr/bin/env bash
# Starts the simulator and the seeded host, then measures.
set -uo pipefail
out=/tmp/out
xcrun simctl list runtimes
runtime=$(xcrun simctl list runtimes | grep -E '^iOS .*SimRuntime\.iOS-[0-9]+-[0-9]+$' | sort -V | tail -1 | awk '{print $NF}')
device=$(xcrun simctl create lab "iPhone 17" "$runtime" || xcrun simctl create lab "iPhone 16" "$runtime")
echo "$runtime $device"
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" -b | tail -3
export CHATBRIDGE_APPROVE_PORT=47930 CHATBRIDGE_BIN=/tmp/lab/fake-chat.mjs FAKE_CHAT_DIR=/tmp/fake-chat
mkdir -p /tmp/fake-chat && printf ok > /tmp/fake-chat/mode && touch /tmp/fake-chat/sent.jsonl
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/lab-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-all-errors http://127.0.0.1:6812/api/health
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
if ! node /tmp/lab/seed.mjs "$PWD/packages/client/dist/daemon-client.js" /tmp/lab/chatbridge-approve; then
  tail -40 "$out/daemon.log"
  exit 1
fi
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
export DEVICE="$device"
for try in 1 2 3; do
  agent-device prepare ios-runner --platform ios --udid "$DEVICE" --session lab --timeout 900000 && break
  sleep 10
done
# Its end may switch the simulator off.
xcrun simctl boot "$DEVICE" 2> /dev/null
xcrun simctl bootstatus "$DEVICE" -b | tail -1
cp /tmp/lab/control.mjs packages/app/scripts/lab-control.mjs
node packages/app/scripts/lab-control.mjs $names 2>&1 | tee "$out/control.log"
status=${PIPESTATUS[0]}
xcrun simctl spawn booted log show --last 5m --predicate 'process BEGINSWITH "Paseo"' 2> /dev/null | tail -400 > "$out/app.log"
cp ~/Library/Logs/DiagnosticReports/Paseo* "$out/" 2> /dev/null
exit "$status"
