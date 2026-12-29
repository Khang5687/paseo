#!/usr/bin/env bash
# One hour on a borrowed real phone. Only after the owner's yes.
#   [FROM=11:15] [TO=12:15] phone-hour.sh <adb serial> <folder with before.apk and after.apk> <built checkout> <output folder>
# The host starts at once; nothing asks the phone anything before FROM. At TO it is off the phone, finished or not.
# An app of its own beside everything else, a throwaway host with made-up chats over the USB cable, no root, no
# setting changed. It stops by itself (guard in phone.mjs), always removes the app, and leaves the phone asleep on Home.
# Each key, touch and word is sent only while our app is in front, checked on the phone in the same command (press in
# phone.mjs); another app there ends the run, and then no key is sent at all, not even HOME.
set -uo pipefail
export ANDROID_SERIAL=$1
# What a rehearsal makes happen (a finger, another app, a stand-in for Google) never happens on a real phone.
[[ $1 == emulator-* ]] || unset INTRUDER PLAY LEAST_MB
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
# Nothing may hang past the hour.
adb() { timeout 60 adb "$@"; }
from=$(date -d "${FROM:-now}" +%s)
to=$(date -d "${TO:-now + 60 minutes}" +%s)
[ "$to" -gt "$from" ] || { echo "TO is not after FROM"; exit 1; }
# Seven minutes to clean up, also after a cable that was out.
export UNTIL=$((to - 420))
for taken in 6812 6813 6900; do
  if (exec 3<> "/dev/tcp/127.0.0.1/$taken") 2> /dev/null; then echo "port $taken is in use on this computer"; exit 1; fi
done
has_app() { adb shell pm list packages "$app" | tr -d '\r' | grep -qx "package:$app"; }
has_link() { adb reverse --list | grep -qE 'tcp:(6900|6812) '; }
for file in "$apks/before.apk" "$apks/after.apk" "$tree/packages/server/dist/scripts/supervisor-entrypoint.js"; do
  [ -f "$file" ] || { echo "missing: $file"; exit 1; }
done
settings() { for kind in system secure global; do adb shell settings list "$kind"; done | sort; }
host=
run=
# Set once the phone is ours to clean up.
phone=
end() {
  trap - EXIT
  trap '' INT TERM
  # First whoever could still send a key.
  if [ -n "$run" ]; then
    helpers=$(pgrep -P "$run")
    { kill "$run"; wait "$run"; } 2> /dev/null
    # An "adb install" would go on without it.
    # shellcheck disable=SC2086
    [ -z "$helpers" ] || kill $helpers 2> /dev/null
  fi
  [ "${INTRUDER:-}" != end ] || { echo "INTRUDER end"; adb shell "am start -a android.settings.SETTINGS; sleep 2"; }
  [ -z "$host" ] || kill "$host"
  [ -n "$phone" ] || exit 1
  left=$((to - $(date +%s) - 60))
  timeout "$((left > 5 ? left : 5))" adb wait-for-device || echo "THE PHONE IS NOT THERE: the app may still be on it"
  # Home and asleep, but only out of our own app or from Home: another app in front means somebody uses the phone.
  front="f=\$(dumpsys window | grep -E 'mFocusedApp=|mCurrentFocus=' | grep -v =null); if echo \"\$f\" | grep -qvE ' ($app|$launcher)/'; then echo \"another app or the lock screen is in front, no key sent: \$f\"; else input keyevent HOME; input keyevent SLEEP; echo 'asleep on Home'; fi"
  # Somebody holds the phone: no key, the app just goes, and the screen goes dark by itself.
  if grep -q '^STOP.*somebody' "$out/control.log"; then echo "somebody uses the phone, no key sent"; else adb shell "$front"; fi
  keeper=$(grep -oP '^GUARD PID \K\d+' "$out/control.log" | tail -1)
  reader=$(grep -oP '^FINGERS PID \K\d+' "$out/control.log" | tail -1)
  [ -z "$keeper" ] || adb shell "grep -q $app /proc/$keeper/cmdline 2> /dev/null && kill $keeper"
  [ -z "$reader" ] || adb shell "grep -q getevent /proc/$reader/cmdline 2> /dev/null && kill $reader"
  sleep 1
  stays=$(adb shell "for p in $keeper $reader; do grep -qE 'getevent|$app' /proc/\$p/cmdline 2> /dev/null && echo \$p; done")
  # Somebody has the phone: the app goes once the screen is dark again, or when the time is over.
  if grep -q '^STOP.*somebody' "$out/control.log"; then
    while [ "$(date +%s)" -lt "$((to - 120))" ] && ! adb shell "dumpsys power | grep -m1 mWakefulness=" | grep -qE 'Asleep|Dozing'; do sleep 5; done
  fi
  was=$(has_app && echo there)
  adb shell pm uninstall "$app"
  # An install that a question of Google Play still holds back would put the app there after us.
  if [ -z "$was" ] && grep -E '^INSTALL(ING|ED) ' "$out/control.log" | tail -1 | grep -q ING; then
    for _ in $(seq 36); do
      [ "$(date +%s)" -lt "$((to - 90))" ] || break
      if has_app; then adb shell pm uninstall "$app"; late=gone; break; fi
      sleep 5
    done
    [ -n "${late:-}" ] || echo "THE INSTALL NEVER ENDED: look again later whether $app is there"
  fi
  adb reverse --remove tcp:6900
  adb reverse --remove tcp:6812
  rm -f "$tree/packages/app/scripts/lab-idle-phone.mjs"
  # Names only: what stands in a setting is nobody's business here.
  settings | diff "$out/settings-before.txt" - | cut -d= -f1 | grep . || echo "settings as before"
  rm -f "$out/settings-before.txt"
  adb shell "dumpsys battery | grep -E '^ *(level|temperature):'; grep MemAvailable /proc/meminfo; dumpsys power | grep mWakefulness=; ps -A | grep $app || echo 'the app does not run'"
  [ -z "$stays" ] || echo "still runs on the phone: $stays"
  date
  # The next run needs the ports of this computer again.
  for _ in $(seq 20); do (exec 3<> /dev/tcp/127.0.0.1/6812) 2> /dev/null || break; sleep 1; done
  if has_app || has_link || [ -n "$stays" ] || { [ -n "$run" ] && kill -0 "$run" 2> /dev/null; }; then echo "NOT CLEAN"; else echo "CLEAN: app, link and driver are gone"; fi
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
echo "host ready $(date +%T)"
# GO: a file that must be there as well before the phone is asked anything.
while [ "$(date +%s)" -lt "$from" ] || { [ -n "${GO:-}" ] && [ ! -e "$GO" ]; }; do
  [ "$(date +%s)" -lt "$UNTIL" ] || exit 1
  sleep 1
done
[ "$(adb get-state)" = device ] || exit 1
if has_app; then
  echo "$app is on this phone already, not ours to remove"
  exit 1
fi
if has_link; then
  echo "somebody links port 6900 or 6812 already"
  exit 1
fi
settings > "$out/settings-before.txt"
launcher=$(adb shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME | tr -d '\r' | tail -1)
launcher=${launcher%%/*}
[ -n "$launcher" ] || exit 1
phone=yes
# The owner's yes for "Don't send" in Google Play's question about our app (Q698). Anything but yes: no tap there.
export PLAY_TAP=${PLAY_TAP:-yes}
: > "$out/control.log"
# In the background, so that a stop from outside reaches it at once.
# shellcheck disable=SC2086
node packages/app/scripts/lab-idle-phone.mjs "$out" 1 ${BUILDS:-after before} >> "$out/control.log" 2>&1 &
run=$!
# Its output goes nowhere else: a pipe would stay open until that sleep ends.
( sleep "$((UNTIL - $(date +%s)))"; echo "STOP the time is over" >> "$out/control.log"; kill "$run" ) > /dev/null 2>&1 &
watchdog=$!
tail -n +1 -f --pid="$run" "$out/control.log" &
wait "$run"
kill "$watchdog" 2> /dev/null
