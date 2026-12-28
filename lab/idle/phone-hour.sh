#!/usr/bin/env bash
# One hour on a borrowed real phone. Only after the owner's yes.
#   phone-hour.sh <adb serial> <folder with before.apk and after.apk> <built checkout> <output folder>
# An app of its own beside everything else, a throwaway host with made-up chats over the USB cable, no root, no
# setting changed. It stops by itself (guard in phone.mjs), always removes the app, and leaves the phone asleep on Home.
set -uo pipefail
export ANDROID_SERIAL=$1
here=$(dirname "$(realpath "$0")")
apks=$(realpath "$2")
tree=$(realpath "$3")
mkdir -p "$4"
out=$(realpath "$4")
app=sh.paseo.debug
# The lab's own seed: fork main's has no streams in its list.
seed=$here/../seed-app-speed.mjs
[ -f "$seed" ] || seed=$here/../../packages/app/scripts/seed-app-speed.mjs
seed=$(realpath "$seed")
[ "$(adb get-state)" = device ] || exit 1
if adb shell pm list packages "$app" | tr -d '\r' | grep -qx "package:$app"; then
  echo "$app is on this phone already, not ours to remove"
  exit 1
fi
for file in "$apks/before.apk" "$apks/after.apk" "$tree/packages/server/dist/scripts/supervisor-entrypoint.js"; do
  [ -f "$file" ] || { echo "missing: $file"; exit 1; }
done
settings() { for kind in system secure global; do adb shell settings list "$kind"; done | sort; }
settings > "$out/settings-before.txt"
host=
end() {
  trap - EXIT
  adb shell pm uninstall "$app"
  adb reverse --remove tcp:6900
  adb reverse --remove tcp:6812
  adb shell rm -f /sdcard/u.xml
  adb shell input keyevent HOME
  adb shell input keyevent SLEEP
  [ -z "$host" ] || kill "$host"
  rm -f "$tree/packages/app/scripts/lab-idle-phone.mjs"
  settings | diff "$out/settings-before.txt" - && echo "settings as before"
  adb shell dumpsys battery | grep -E "level|temperature"
}
trap end EXIT
trap 'exit 1' INT TERM
cd "$tree" || exit 1
env -u PASEO_AGENT_ID PASEO_HOME="$out/home" PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
  PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false node packages/server/dist/scripts/supervisor-entrypoint.js \
  >> "$out/daemon.log" 2>&1 &
host=$!
export LINE="$here/line.mjs" WORLD="$out/world.json" APKS="$apks" PART=phone
node "$seed" --url http://127.0.0.1:6812 --projects "$out/projects" --world "$WORLD" \
  --client "$tree/packages/client/dist/daemon-client.js" || exit 1
cp "$here/phone.mjs" packages/app/scripts/lab-idle-phone.mjs
adb shell "input keyevent WAKEUP; wm dismiss-keyguard"
timeout 3300 node packages/app/scripts/lab-idle-phone.mjs "$out" 1 before after 2>&1 | tee "$out/control.log"
