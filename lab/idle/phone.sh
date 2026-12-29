#!/usr/bin/env bash
# Starts the emulator and a seeded host, then measures every variant in turn, round after round.
set -uo pipefail
out=/tmp/out
mkdir -p "$out"
export PATH=$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
# The borrowed phone runs Android 16.
[[ ${PART:-} == hour || ${PART:-} == decide ]] && level=36 || level=35
image="system-images;android-$level;google_apis;x86_64"
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "emulator" "$image" > /dev/null
export ANDROID_AVD_HOME=/tmp/avd
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n lab -k "$image" -d pixel_7 > /dev/null
# The owner's phone: 1440x3168, shown as 1080x2376.
[ "${PART:-}" = decide ] && screen="-skin 1440x3168 -dpi-device 640" || screen=
# shellcheck disable=SC2086
emulator -avd lab -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 4096 -cores 3 $screen \
  > "$out/emulator.log" 2>&1 &
timeout 400 adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done' || exit 1
if [ "${PART:-}" = decide ]; then bash /tmp/lab/idle/decide.sh /tmp/apk "$PWD" "$out" 2>&1 | tee "$out/decide.log"; exit 0; fi
if [ "${PART:-}" = hour ]; then
  export PLAY_TAP=yes
  # The rehearsal of the hour on a real phone: the same script, without root.
  export ANDROID_SERIAL=emulator-5554
  sleep 90 # Android's own first start still writes settings and shows things
  adb shell "input keyevent WAKEUP; wm dismiss-keyguard; input keyevent HOME"
  adb shell dumpsys input > "$out/dumpsys-input.txt"
  # Like the borrowed phone's firewall: no app has the network, only what comes over the cable.
  adb root; sleep 3; adb wait-for-device
  for tables in iptables ip6tables; do
    adb shell "$tables -I OUTPUT -m owner --uid-owner 10000-19999 -j REJECT; $tables -I OUTPUT -o lo -j ACCEPT; $tables -S OUTPUT | head -4"
  done
  adb unroot; sleep 3; adb wait-for-device
  bash /tmp/lab/idle/standin/build.sh || exit 1
  mkdir -p "$out/intruders"
  bash /tmp/lab/idle/intruders.sh /tmp/apk "$PWD" "$out/intruders" 2>&1 | tee "$out/intruders.log"
  bash /tmp/lab/idle/phone-hour.sh emulator-5554 /tmp/apk "$PWD" "$out/hour" 2>&1 | tee "$out/hour.log"
  rm -rf "$out/hour/home" "$out/hour/projects"
  MOMENTS=finger bash /tmp/lab/idle/intruders.sh /tmp/apk "$PWD" "$out/intruders" 2>&1 | tee -a "$out/intruders.log"
  # The keyboard's pen page now lies over the app: no word may go in there, and the run goes on.
  TO="now + 13 minutes" BUILDS=after bash /tmp/lab/idle/phone-hour.sh emulator-5554 /tmp/apk "$PWD" "$out/covered" 2>&1 | tee "$out/covered.log"
  rm -rf "$out/covered/home" "$out/covered/projects"
  # The order for the phone without typing, should the pen page win.
  TYPES=no TO="now + 14 minutes" BUILDS=after bash /tmp/lab/idle/phone-hour.sh emulator-5554 /tmp/apk "$PWD" "$out/untyped" 2>&1 | tee "$out/untyped.log"
  rm -rf "$out/untyped/home" "$out/untyped/projects"
  exit 0
fi
adb root; sleep 3; adb wait-for-device
adb shell setenforce 0
adb shell settings put global package_verifier_enable 0
adb shell svc power stayon true
adb shell wm dismiss-keyguard
adb shell wm size 540x1200
adb shell wm density 210
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/speed-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
node /tmp/lab/seed-app-speed.mjs --url http://127.0.0.1:6812 --projects /tmp/speed-projects --world /tmp/world.json \
  --client "$PWD/packages/client/dist/daemon-client.js" || exit 1
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
cp /tmp/lab/idle/phone.mjs packages/app/scripts/lab-idle-phone.mjs
timeout 10000 node packages/app/scripts/lab-idle-phone.mjs "$out" "${ROUNDS:-2}" $names 2>&1 | tee "$out/control.log"
adb logcat -d -t 3000 > "$out/logcat.txt"
