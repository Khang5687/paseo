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

export POST_CARD_PORT=47931 CHATBRIDGE_APPROVE_PORT=47930 CHATBRIDGE_BIN=/tmp/lab/fake-chat.mjs FAKE_CHAT_DIR=/tmp/fake-chat
mkdir -p /tmp/fake-chat && printf ok > /tmp/fake-chat/mode && touch /tmp/fake-chat/sent.jsonl
env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/lab-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
node /tmp/lab/seed.mjs "$PWD/packages/client/dist/daemon-client.js" /tmp/lab/chatbridge-approve /tmp/lab/post-card || exit 1
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
cp /tmp/lab/control.mjs packages/app/scripts/lab-control.mjs
timeout 4800 node packages/app/scripts/lab-control.mjs $names 2>&1 | tee "$out/control.log"
status=${PIPESTATUS[0]}
adb logcat -d -t 2000 > "$out/logcat.txt"
exit "$status"
