#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh): the same hard flick in upstream's own pair.
PICTURES=0 node lab/gpui/measure.mjs clean "$RUNNER_TEMP/seed.json" "$OUT"
store=~/Library/Application\ Support/react-native-gpui-paseo-gpui
mv "$store" "$RUNNER_TEMP/ours/fork"
mv "$RUNNER_TEMP/ours/upstream" "$store"
up="$RUNNER_TEMP/up"
mkdir -p "$OUT/upjump"
echo '{"gpui":{"longA":{"x":43,"y":307,"w":200,"h":36}},"electron":{"longA":{"x":43,"y":307,"w":200,"h":36}}}' > "$OUT/upjump/places.json"
export GPUI_APP="$up/gpui/Paseo GPUI.app" ELECTRON_APP="$up/electron/Paseo.app"
node lab/gpui/measure.mjs jump "$RUNNER_TEMP/seed.json" "$OUT/upjump"
