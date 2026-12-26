#!/usr/bin/env bash
# dry.sh: the whole sitting on GitHub's emulator. PLAN: blocks with their turns, split by ";".
set -uo pipefail
export T=/tmp/note8 REPO=$PWD SERIAL=emulator-5554 DRY=1 HERE=$GITHUB_WORKSPACE/labsrc/lab/note8
mkdir -p $T/out
export PATH=$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
image="system-images;android-36;google_apis;x86_64"
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "emulator" "$image" > /dev/null
export ANDROID_AVD_HOME=/tmp/avd
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n lab -k "$image" -d pixel_7 > /dev/null
emulator -avd lab -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 5400 -cores 3 \
  > $T/out/emulator.log 2>&1 &
timeout 400 adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done' || exit 1
adb shell wm size 540x1110
adb shell wm density 210
adb shell settings put global package_verifier_enable 0
cp "$HERE/../../packages/app/scripts/seed-app-speed.mjs" /tmp/seed.mjs
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/speed-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> $T/out/daemon.log 2>&1 &
node /tmp/seed.mjs --url http://127.0.0.1:6812 --projects /tmp/speed-projects --world $T/world.json \
  --client "$PWD/packages/client/dist/daemon-client.js" || exit 1
node "$HERE/note8.mjs" look
node "$HERE/note8.mjs" begin
IFS=';' read -ra steps <<< "$PLAN"
for step in "${steps[@]}"; do
  read -ra words <<< "$step"
  echo "== $step"
  node "$HERE/note8.mjs" "${words[@]}" 2>&1 | tee "$T/out/${words[0]}.log"
done
node "$HERE/note8.mjs" end
adb logcat -d -t 3000 > $T/out/logcat.txt
ls -la $T/out
