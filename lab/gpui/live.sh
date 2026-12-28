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
run list
find ~/Library -maxdepth 4 -iname '*paseo*' -not -path '*/Caches/com.apple*' 2> /dev/null
find ~/Library/Application\ Support -ipath '*gpui*' -maxdepth 4 -exec ls -lad {} + 2> /dev/null | head -40
# The native app starts from nothing again.
mkdir -p "$RUNNER_TEMP/old"
for dir in ~/Library/Application\ Support/*gpui* ~/Library/Preferences/sh.paseo.gpui* ~/Library/Caches/*gpui*; do
  [[ -e $dir ]] && mv "$dir" "$RUNNER_TEMP/old/$RANDOM"
done
run list
run calibrate || exit
run profile
run quitting
run measure 5
cp ~/Library/Logs/DiagnosticReports/*.ips "$OUT/"
