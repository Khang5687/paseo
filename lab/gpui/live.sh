#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh).
# Our Electron app fetches its own update when it can: not while it is measured.
echo "127.0.0.1 github.com api.github.com" | sudo tee -a /etc/hosts > /dev/null
trap 'sudo sed -i "" "/github.com/d" /etc/hosts' EXIT
seed="$RUNNER_TEMP/seed.json"
run() { node lab/gpui/measure.mjs "$1" "$seed" "$OUT" "${2:-}"; }
rm -f "$OUT"/cal-* "$OUT"/p[0-9]* "$OUT"/extra-* "$OUT"/electron-* "$OUT"/gpui-0*
defaults write com.apple.CrashReporter DialogType none
pkill UserNotificationCenter
cp ~/Library/Logs/DiagnosticReports/*.ips "$OUT/"
export PICTURES=0
run clean
run plugin off
mkdir -p "$OUT/oldstore"
find "$RUNNER_TEMP/old" -path '*storage*' -name '*.json' -exec cp {} "$OUT/oldstore/" \;
run calibrate || exit
run profile
run quitting
run measure 5
cp ~/Library/Logs/DiagnosticReports/*.ips "$OUT/"
