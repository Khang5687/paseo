#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh): upstream's own pair of last night.
seed="$RUNNER_TEMP/seed.json"
gzip -f "$OUT"/sample-gpui-*.txt
up="$RUNNER_TEMP/up"
mkdir -p "$up" "$OUT/up"
cd "$up" || exit
if [[ ! -d "$up/gpui/Paseo GPUI.app" ]]; then
  gh release download v0.22.5-nightly.20261226.1 -R getpaseo/paseo -p '*macOS-arm64*.dmg' -p '*-arm64.zip' --clobber
  ls -la
  mkdir -p gpui electron
  hdiutil attach ./*macOS-arm64*.dmg -nobrowse -readonly -mountpoint "$RUNNER_TEMP/updmg"
  ls "$RUNNER_TEMP/updmg"
  ditto "$RUNNER_TEMP/updmg" gpui
  hdiutil detach "$RUNNER_TEMP/updmg"
  ditto -x -k "$(ls ./Paseo-0*-arm64.zip | head -1)" electron
  ls gpui electron
fi
cd "$GITHUB_WORKSPACE" || exit
defaults write com.apple.CrashReporter DialogType none
PICTURES=0 node lab/gpui/measure.mjs clean "$seed" "$OUT"
export GPUI_APP="$up/gpui/Paseo GPUI.app" ELECTRON_APP="$up/electron/Paseo.app"
node lab/gpui/measure.mjs show "$seed" "$OUT/up"
