#!/usr/bin/env bash
# Starts the emulator and a host with a few chats, then takes the pictures.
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
adb shell settings put global package_verifier_enable 0
adb shell svc power stayon true
adb shell wm dismiss-keyguard

wrangler=$(ls "$PWD"/{packages/app/,}node_modules/wrangler/bin/wrangler.js 2>/dev/null | head -1)
(cd packages/relay && exec node "$wrangler" dev --local --var PASEO_RELAY_UPSTREAM: --ip 127.0.0.1 --port 6813 \
  --live-reload=false --show-interactive-dev-session=false) > "$out/relay.log" 2>&1 &
for _ in $(seq 60); do curl -s -o /dev/null http://127.0.0.1:6813/ && break; sleep 1; done
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/lab-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=true \
  PASEO_RELAY_ENDPOINT=127.0.0.1:6813 PASEO_RELAY_PUBLIC_ENDPOINT=localhost:6813 PASEO_RELAY_USE_TLS=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
sudo apt-get install -y -q qpdf > /dev/null
node /tmp/lab/seed.mjs "$PWD/packages/client/dist/daemon-client.js" || exit 1
# Two real apps that open Word files, for Android's list of apps.
for app in org.documentfoundation.libreoffice_133:4c1162398ce8d96ff9dad91165945892f7f57428f3a59a08085d9dd39c125469 \
  at.tomtasche.reader_43000:d84c26417d4af6a8a5c6a0aefe21d380eccd20be59f897b888726485bf2d9e77; do
  curl -sfL --retry 3 -o /tmp/reader.apk "https://f-droid.org/repo/${app%%:*}.apk"
  echo "${app##*:}  /tmp/reader.apk" | sha256sum -c - && adb install /tmp/reader.apk
done
bash /tmp/lab/cloud/build.sh && adb install /tmp/cloud.apk
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
cp /tmp/lab/control.mjs packages/app/scripts/lab-control.mjs
timeout 4800 node packages/app/scripts/lab-control.mjs $names 2>&1 | tee "$out/control.log"
status=${PIPESTATUS[0]}
adb logcat -d -t 20000 > "$out/logcat.txt"
adb logcat -b crash -d > "$out/crash.txt"
exit "$status"
