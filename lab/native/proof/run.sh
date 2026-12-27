#!/usr/bin/env bash
# Starts the emulator and a throwaway host, then runs drive.mjs for each variant.
set -uo pipefail
out=/tmp/out
mkdir -p "$out"
export PATH=$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
image="system-images;android-35;google_apis;x86_64"
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "emulator" "$image" > /dev/null
export ANDROID_AVD_HOME=/tmp/avd
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n lab -k "$image" -d pixel_7 > /dev/null
emulator -avd lab -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 4096 -cores 3 \
  > "$out/emulator.log" 2>&1 &
timeout 400 adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done' || exit 1
adb root
sleep 3
adb wait-for-device
adb shell setenforce 0
adb shell settings put global package_verifier_enable 0
adb shell svc power stayon true
adb shell wm dismiss-keyguard
adb shell wm size 540x1200
adb shell wm density 210
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
  adb shell settings put global "$scale" 0
done
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/proof-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
cp /tmp/lab/native/proof/drive.mjs packages/app/scripts/proof-drive.mjs
names=""
for pair in $VARIANTS; do names="$names ${pair%%=*}"; done
# shellcheck disable=SC2086
timeout 3000 node packages/app/scripts/proof-drive.mjs "$out" $names
status=$?
adb logcat -d -t 4000 > "$out/logcat.txt"
exit $status
