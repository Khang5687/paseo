#!/usr/bin/env bash
# dry.sh: find.mjs on an emulator, as it will run on the phone, then its bad ways out: another app in front, the app
# stopped from outside, and a phone that does not take the sign of life. Red unless each ends the way it should.
set -uo pipefail
lab=$GITHUB_WORKSPACE/lab/note8
out=/tmp/out
mkdir -p "$out"
export RELEASE=$GITHUB_WORKSPACE PATH=$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
export SERIAL=emulator-5554 APP=sh.paseo.speedfind ANDROID_AVD_HOME=/tmp/avd
phone() { adb -s "$SERIAL" shell "$@"; }

sha256sum /tmp/apk/speedfind.apk
"$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2" dump badging /tmp/apk/speedfind.apk | grep -E "^package|native-code|application-label:"

(bash "$lab/host.sh" fill && bash "$lab/host.sh" start) > "$out/host-start.txt" 2>&1 &
host=$!

mkdir -p "$ANDROID_AVD_HOME"
for level in 36 35; do
  image="system-images;android-$level;google_apis;x86_64"
  yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "emulator" "$image" > /dev/null 2>&1
  [[ -d $ANDROID_HOME/system-images/android-$level/google_apis/x86_64 ]] && break
done
echo "image: $image"
echo no | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n lab -k "$image" -d pixel_7 > /dev/null
# The Note 8's shape at its smallest setting: this machine draws without a graphics chip.
sed -i -E 's/^(hw.lcd.height) *=.*/\1=1480/; s/^(hw.lcd.width) *=.*/\1=720/; s/^(hw.lcd.density) *=.*/\1=280/; /^skin\./d; /^showDeviceFrame/d' /tmp/avd/lab.avd/config.ini
grep hw.lcd /tmp/avd/lab.avd/config.ini
emulator -avd lab -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 4096 -cores 3 \
  > "$out/emulator.log" 2>&1 &
timeout 400 adb -s "$SERIAL" wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done' || exit 1
phone settings put global package_verifier_enable 0
phone svc power stayon true
phone wm dismiss-keyguard
phone mkdir -p /data/local/tmp/speed
adb -s "$SERIAL" install -r -g /tmp/apk/speedfind.apk || exit 1
wait "$host" || { cat "$out/host-start.txt" "$lab/host.log"; exit 1; }
cat "$out/host-start.txt"
sleep 20
adb -s "$SERIAL" logcat -c

bad=0
expect() { # <what> <wanted> <got>
  if [[ $2 == "$3" ]]; then echo "GOOD $1: $3"; else
    echo "BAD $1: $3 instead of $2"
    bad=1
  fi
}
# After every run: the app is stopped and no reverse is left.
left() {
  expect "$1, app processes left" "" "$(phone pidof $APP | tr -d '\r')"
  expect "$1, reverses left" "" "$(adb -s "$SERIAL" reverse --list | grep -E '6832|6910')"
}

# How old the sign of life gets.
(while :; do
  phone 'echo $(($(date +%s) - $(stat -c %Y /data/local/tmp/speed/alive 2> /dev/null || echo 0)))'
  sleep 2
done) > "$out/alive-ages.txt" 2>&1 &
ages=$!
start=$SECONDS
OUT=$out/main node "$lab/find.mjs" 2>&1 | tee "$out/main.log"
expect "the real run, exit" 0 "${PIPESTATUS[0]}"
kill "$ages"
echo "the real run took $((SECONDS - start)) s"
echo "the oldest sign of life: $(awk '$1 < 100000' "$out/alive-ages.txt" | sort -n | tail -1) s"
expect "oldest sign of life under 30 s" yes "$(awk '$1 < 100000' "$out/alive-ages.txt" | sort -n | tail -1 | awk '{print ($1 < 30) ? "yes" : "no"}')"
expect "old words on the screen" "8 of 8" "$(grep -oE '[0-9]+ of 8' "$out/main/find.md")"
left "the real run"
adb -s "$SERIAL" logcat -d -t 3000 > "$out/logcat.txt"
cat "$out/main/find.md" >> "$GITHUB_STEP_SUMMARY"

# <name> <line to wait for> <command>: runs find.mjs and does the command as soon as it says that line.
disturb() {
  : > "$out/$1.log"
  OUT=$out/$1 node "$lab/find.mjs" >> "$out/$1.log" 2>&1 &
  local find=$!
  timeout 120 grep -qm1 "$2" <(tail -n +1 -f --pid=$find "$out/$1.log")
  eval "$3"
  wait "$find"
  code=$?
  echo "--- $1"
  cat "$out/$1.log"
}
disturb focus "the chat is open" "phone am start -a android.settings.SETTINGS"
expect "another app in front, exit" 3 "$code"
expect "another app in front, inputs" "inputs sent 0" "$(grep -o 'inputs sent .*' "$out/focus.log")"
expect "the other app still in front" yes "$(phone dumpsys window | grep mCurrentFocus | grep -q settings && echo yes)"
left "another app in front"
phone input keyevent 3
sleep 3

disturb killed "jasperlune found" "phone am force-stop $APP"
expect "the app stopped from outside, exit" 5 "$code"
expect "the app stopped from outside, tries kept" 1 "$(node -p "JSON.parse(require('fs').readFileSync('$out/killed/find.json')).tries.length")"
left "the app stopped from outside"

phone rm -r /data/local/tmp/speed
OUT=$out/alive node "$lab/find.mjs" > "$out/alive.log" 2>&1
expect "no sign of life, exit" 4 "$?"
left "no sign of life"

bash "$lab/host.sh" stop
expect "the daemon stops, exit" 0 "$?"
cp "$lab/host.log" "$out/"
exit $bad
