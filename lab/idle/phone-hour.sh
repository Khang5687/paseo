#!/usr/bin/env bash
# One hour on a borrowed real phone. Only after the owner's yes.
#   phone-hour.sh <adb serial> <folder with before.apk and after.apk> <built checkout> <output folder>
# An app of its own beside everything else, a throwaway host with made-up chats over the USB cable, no root, no
# setting changed. It stops by itself (guard in phone.mjs), always removes the app, and leaves the phone asleep on Home.
# Each key, touch and word is sent only while our app is in front, checked on the phone in the same command (press in
# phone.mjs); another app there ends the run, and then no key is sent at all, not even HOME.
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
port=${ANDROID_ADB_SERVER_PORT:-5037}
# Another version of adb would end the running server, and other agents share it.
if exec 3<> "/dev/tcp/127.0.0.1/$port"; then
  printf '000Chost:version' >&3
  IFS= read -r -n 12 -t 5 theirs <&3
  exec 3>&-
  ours=$(printf 'OKAY0004%04x' "$(adb version | sed -n 's/.*version 1\.0\.//p')")
  [ "$theirs" = "$ours" ] || { echo "the running adb server is another version: $theirs, ours $ours"; exit 1; }
fi 2> /dev/null
[ "$(adb get-state)" = device ] || exit 1
has_app() { adb shell pm list packages "$app" | tr -d '\r' | grep -qx "package:$app"; }
has_link() { adb reverse --list | grep -qE 'tcp:(6900|6812) '; }
if has_app; then
  echo "$app is on this phone already, not ours to remove"
  exit 1
fi
if has_link; then
  echo "somebody links port 6900 or 6812 already"
  exit 1
fi
for file in "$apks/before.apk" "$apks/after.apk" "$tree/packages/server/dist/scripts/supervisor-entrypoint.js"; do
  [ -f "$file" ] || { echo "missing: $file"; exit 1; }
done
settings() { for kind in system secure global; do adb shell settings list "$kind"; done | sort; }
settings > "$out/settings-before.txt"
launcher=$(adb shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME | tr -d '\r' | tail -1)
launcher=${launcher%%/*}
host=
run=
end() {
  trap - EXIT
  trap '' INT TERM
  # First whoever could still send a key.
  [ -z "$run" ] || { kill "$run"; wait "$run"; } 2> /dev/null
  [ -z "$host" ] || kill "$host"
  timeout 600 adb wait-for-device
  # Home and asleep, but only out of our own app or from Home: another app in front means somebody uses the phone.
  front="f=\$(dumpsys window | grep mFocusedApp= | grep -v =null); if echo \"\$f\" | grep -qvE ' ($app|$launcher)/'; then echo \"another app is in front, no key sent: \$f\"; else input keyevent HOME; input keyevent SLEEP; echo 'asleep on Home'; fi"
  adb shell "$front"
  adb shell pm uninstall "$app"
  adb reverse --remove tcp:6900
  adb reverse --remove tcp:6812
  rm -f "$tree/packages/app/scripts/lab-idle-phone.mjs"
  settings | diff "$out/settings-before.txt" - && echo "settings as before"
  adb shell dumpsys battery | grep -E "level|temperature"
  if has_app || has_link || { [ -n "$run" ] && kill -0 "$run" 2> /dev/null; }; then echo "NOT CLEAN"; else echo "CLEAN: app, link and driver are gone"; fi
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
# In the background, so that a stop from outside reaches it at once.
# shellcheck disable=SC2086
node packages/app/scripts/lab-idle-phone.mjs "$out" 1 ${BUILDS:-before after} > "$out/control.log" 2>&1 &
run=$!
( sleep 3300; kill "$run" 2> /dev/null ) &
watchdog=$!
tail -n +1 -f --pid="$run" "$out/control.log" &
wait "$run"
kill "$watchdog" 2> /dev/null
