#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh): upstream's own pair of last night.
seed="$RUNNER_TEMP/seed.json"
up="$RUNNER_TEMP/up"
defaults write com.apple.CrashReporter DialogType none
PICTURES=0 node lab/gpui/measure.mjs clean "$seed" "$OUT"
export GPUI_APP="$up/gpui/Paseo GPUI.app" ELECTRON_APP="$up/electron/Paseo.app"
# Upstream's native app starts from nothing: with our saved settings it stays on "Connecting".
mkdir -p "$RUNNER_TEMP/ours" "$OUT/up"
mv ~/Library/Application\ Support/react-native-gpui-paseo-gpui "$RUNNER_TEMP/ours/$RANDOM"
node lab/gpui/measure.mjs show "$seed" "$OUT/up"
node lab/gpui/measure.mjs profile "$seed" "$OUT/up"
gzip -f "$OUT"/up/sample-gpui-*.txt
