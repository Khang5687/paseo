#!/usr/bin/env bash
# Starts the emulator, then measures every variant in turn, round after round.
set -uo pipefail
out=/tmp/out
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
adb shell settings put global package_verifier_enable 0
adb shell svc power stayon true
adb shell wm dismiss-keyguard

names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
cd "/tmp/v/${names%%$'\n'*}"
timeout "${LIMIT:-10800}" node lab-run/android.mjs $names 2>&1 | tee "$out/android.log"
result=$?
adb logcat -d -t 3000 > "$out/logcat.txt"
node lab-run/report.mjs "$out/android.json" | tee "$out/table.md"
cat "$out/table.md" >> "$GITHUB_STEP_SUMMARY"
grep -E "^(MISS|FAILED)" "$out/android.log"
exit $result
