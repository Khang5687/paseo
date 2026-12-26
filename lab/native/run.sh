#!/usr/bin/env bash
# Starts the emulator and the seeded host, then measures every variant in turn, round after round.
set -uo pipefail
out=/tmp/out
mkdir -p "$out"
export PATH=$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
image="system-images;android-35;google_apis;x86_64"
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "emulator" "$image" > /dev/null
export ANDROID_AVD_HOME=/tmp/avd
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n lab -k "$image" -d pixel_7 > /dev/null
# "tight": one core less, so that work beside a tap always costs the tap.
cores=3
[[ $LABEL == *tight* ]] && cores=2
emulator -avd lab -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 4096 -cores $cores \
  > "$out/emulator.log" 2>&1 &
timeout 400 adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done' || exit 1
adb root; sleep 3; adb wait-for-device
if [[ $LABEL == *trace* ]]; then
  sudo apt-get install -y "linux-tools-$(uname -r)" > /dev/null 2>&1 || echo "no perf"
  adb shell 'for pid in $(ls /proc | grep "^[0-9]*$"); do echo "$pid $(tr "\0" " " < /proc/$pid/cmdline 2>/dev/null)"; done' > "$out/phone-programs.txt"
fi
adb shell setenforce 0
adb shell settings put global package_verifier_enable 0
adb shell svc power stayon true
adb shell wm dismiss-keyguard
# The same layout in a quarter of the pixels: this machine draws them without a graphics chip.
if [[ $LABEL == *tablet* ]]; then
  adb shell wm size 820x1180
  adb shell wm density 160
else
  adb shell wm size 540x1200
  adb shell wm density 210
fi

[[ $LABEL != *long* ]] || node /tmp/lab/native/long-reply.mjs || exit 1
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/speed-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
node /tmp/lab/seed-app-speed.mjs --url http://127.0.0.1:6812 --projects /tmp/speed-projects --world /tmp/world.json \
  --client "$PWD/packages/client/dist/daemon-client.js" || exit 1
# "busy": another program in the phone takes a steady share of a core, so taps land near every edge there is.
if [[ $LABEL == *busy* ]]; then
  adb shell 'nohup sh -c "while :; do i=0; while [ \$i -lt 4000 ]; do i=\$((i+1)); done; sleep 0.02; done" > /dev/null 2>&1 &'
fi
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
cp /tmp/lab/native/control.mjs packages/app/scripts/lab-control.mjs
timeout 10000 node packages/app/scripts/lab-control.mjs "$out" "$ROUNDS" $names 2>&1 | tee "$out/control.log"
adb logcat -d -t 3000 > "$out/logcat.txt"
for file in /tmp/apk/mapping-*.txt; do gzip -c "$file" > "$out/$(basename "$file").gz"; done
