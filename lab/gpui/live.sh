#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh): our app with the working ring on a slow timer,
# in turns with the app as it was.
seed="$RUNNER_TEMP/seed.json"
cd "$RUNNER_TEMP" || exit
if [[ ! -d slow ]]; then
  rm -rf jsnew
  gh run download 52212978353 -R "$GITHUB_REPOSITORY" -n js -D jsnew || exit
  mkdir slow
  ditto "$GPUI_APP" "slow/Paseo GPUI.app"
  cp jsnew/index.bundle "slow/Paseo GPUI.app/Contents/Resources/index.bundle"
  codesign --force --sign - --options runtime --entitlements "$GITHUB_WORKSPACE/packages/app/gpui/desktop/entitlements.mac.adhoc.plist" "slow/Paseo GPUI.app"
  # Our own saved settings back in place of upstream's.
  store=~/Library/Application\ Support/react-native-gpui-paseo-gpui
  mv "$store" "ours/upstream"
  for dir in ours/*; do [[ $dir == ours/upstream ]] || mv "$dir" "$store"; done
  ls -la "$store/paseo-gpui"
fi
cd "$GITHUB_WORKSPACE" || exit
export MOTION=full ONLY=gpui
was="$GPUI_APP"
PICTURES=0 node lab/gpui/measure.mjs clean "$seed" "$OUT"
for turn in 1 2 3; do
  for app in slow was; do
    echo "== $app $turn"
    mkdir -p "$OUT/ring-$app-$turn"
    cp "$OUT/places.json" "$OUT/ring-$app-$turn/"
    GPUI_APP="$was"
    [[ $app == slow ]] && GPUI_APP="$RUNNER_TEMP/slow/Paseo GPUI.app"
    export GPUI_APP
    node lab/gpui/measure.mjs profile "$seed" "$OUT/ring-$app-$turn"
    gzip -f "$OUT/ring-$app-$turn"/sample-*.txt
  done
done
