#!/usr/bin/env bash
# Rehearsal on an emulator that behaves like a real phone: its screen goes dark by itself after 30 s, its lock is
# real. decide.sh <apks> <built checkout> <out>. Each run ends with one RUN line, PASS or FAIL.
set -uo pipefail
here=$(dirname "$(realpath "$0")")
apks=$1 tree=$2 out=$3
export ANDROID_SERIAL=emulator-5554 PLAY_TAP=yes BUILDS=after
theirs=sh.paseo.debug
PIN=1234
sleep 90 # Android's own first start still writes settings and shows things
adb shell "wm size 1080x2376; wm density 480; input keyevent WAKEUP; wm dismiss-keyguard; input keyevent HOME"
adb shell "settings put global stay_on_while_plugged_in 0; settings put system screen_off_timeout 30000; locksettings set-disabled false"
is() { adb shell "dumpsys power 2> /dev/null | grep -m1 mWakefulness=" | tr -d '\r' | tr -d ' '; }

# The owner's own Paseo, played by an earlier lab app under its name.
adb install -g "$(find /tmp/theirs -name base.apk | head -1)" > /dev/null
adb shell am start -W -n "$theirs/.MainActivity" > /dev/null
sleep 25
adb shell "input keyevent HOME; am force-stop $theirs"
their_files() { adb shell "su 0 sh -c 'cd /data/data/$theirs && find . -type f -print0 | sort -z | xargs -0 md5sum'" | md5sum; }
before=$(their_files)
echo "files of $theirs: $(adb shell "su 0 find /data/data/$theirs -type f" | wc -l)"

adb shell input keyevent WAKEUP
echo "lit: $(is)"
sleep 40
echo "after 40 s without a touch: $(is)"

key=$(adb shell getevent -lp 2> /dev/null | tr -d '\r' | awk '/^add/ { device = $4 } /KEY_F3( |$)/ { print device; exit }')
echo "a real button to press: F3 on ${key:-nothing}"
# A button of the phone itself, as getevent sees it: not one of adb's.
button() { adb shell "su 0 sh -c 'for v in 1 0; do sendevent $key 1 61 \$v; sendevent $key 0 0 0; done'"; }
is_shut() { adb shell "dumpsys window policy | grep -q ' showing=true'"; }
unlock() {
  for _ in 1 2 3; do
    adb shell "input keyevent WAKEUP; wm dismiss-keyguard; sleep 1; input text $PIN; input keyevent ENTER; sleep 2"
    is_shut || return 0
  done
  echo "the pretended owner cannot unlock"
}
# Plays the owner: 3 s after "HIS TURN" he touches the phone and opens the lock. owner <run's folder> <how often>
owner() {
  seen=0
  while sleep 1 && [ "$seen" -lt "$2" ]; do
    turns=$(grep -c '^HIS TURN' "$1/control.log" 2> /dev/null)
    [ "${turns:-0}" -gt "$seen" ] || continue
    seen=$turns
    sleep 3
    button
    unlock
  done
}
judge() {
  log=$out/$1/control.log
  if grep -qE "$2" "$log" && grep -q '^CLEAN' "$out/$1.log" && grep -q "$theirs as before: .*lastUpdateTime" "$out/$1.log"; then said=PASS; else said=FAIL; fi
  echo "RUN $1: $said | $(grep -E '^(STOP|VERDICT|WAY BACK)' "$log" | cut -c1-260 | tr '\n' ';')"
  echo "   $(grep -E 'no key sent|asleep on Home|are back|as before|CLEAN' "$out/$1.log" | cut -c1-200 | tr '\n' ';')"
  echo "   at the end: $(is), brightness mode $(adb shell settings get system screen_brightness_mode | tr -d '\r'), app: $(adb shell pm list packages sh.paseo | tr -d '\r' | tr '\n' ' ')"
  adb shell "input keyevent HOME"
  rm -rf "$out/$1/home" "$out/$1/projects"
}
run() { bash "$here/phone-hour.sh" "$ANDROID_SERIAL" "$apks" "$tree" "$out/$1" > "$out/$1.log" 2>&1; }
# After: a line in control.log; then: what to do 5 s later.
when() { until grep -q "$2" "$out/$1/control.log" 2> /dev/null; do sleep 1; done; sleep 5; echo "at $(date -u +%T) in $1: $3"; $3; }

adb shell "settings put system screen_brightness_mode 1; cmd audio set-volume 3 7" > /dev/null
adb shell locksettings set-pin "$PIN"
export ORDER=decide DIM=yes

# 1. The run for the owner's phone, whole. It starts on a locked, dark phone.
adb shell input keyevent SLEEP
# "Moments: windows" in the commit: only the three windows of 1b.
if [ "${MOMENTS:-}" != windows ]; then
  owner "$out/whole" 4 & helper=$!
  TO="now + 26 minutes" run whole
  kill "$helper" 2> /dev/null
  judge whole '^VERDICT GOOD'
fi

# 1b. The same with Google Play's question during the install, played by an app of ours (standin). About our app: one
# "Don't send", and the run goes on to its verdict. About another app, or another question: no tap, the app goes.
# asks <moment> <his unlocks> <what the log must say> <buttons that may get a finger>
asks() {
  adb shell am force-stop sh.paseo.standin
  adb logcat -c
  owner "$out/$1" "$2" & helper=$!
  PLAY=sh.paseo.standin INTRUDER=$1 AWAY=15 TO="now + 14 minutes" run "$1"
  kill "$helper" 2> /dev/null
  pressed=$(adb logcat -d -s STANDIN:I | grep -oP 'BUTTON \K.*' | tr -d '\r' | tr '\n' ';')
  adb shell am force-stop sh.paseo.standin
  grep '^PLAY ' "$out/$1/control.log"
  judge "$1" "$3"
  [ "$pressed" = "$4" ] && said=PASS || said=FAIL
  echo "BUTTONS $1: $said, a finger on: ${pressed:-none}, wanted: ${4:-none}"
}
# His phone's own time until dark: with 30 s the screen went dark while the script still looked at the window.
adb shell settings put system screen_off_timeout 120000
if bash "$here/standin/build.sh"; then
  asks play 2 '^VERDICT GOOD' "Don't send;"
  asks playother 1 '^STOP .*not that question about our app, no tap' ""
  asks playwords 1 '^STOP .*not that question about our app, no tap' ""
  adb uninstall sh.paseo.standin
else
  echo "RUN play: FAIL | the stand-in was not built"
fi
adb shell settings put system screen_off_timeout 30000
if [ "${MOMENTS:-}" = windows ]; then
  if [ "$(their_files)" = "$before" ]; then echo "every file of $theirs as before"; else echo "FAIL: files of $theirs changed"; fi
  exit 0
fi

# 2. He opens it at the start only: no key into the lock screen, the app goes.
owner "$out/nobody" 1 & helper=$!
AWAY=15 TO="now + 16 minutes" run nobody
kill "$helper" 2> /dev/null
judge nobody '^STOP .*nobody unlocked'

# 3. Somebody presses a button while it is dark.
owner "$out/taken" 1 & helper=$!
when taken '^DARK' button & other=$!
AWAY=60 TO="now + 14 minutes" run taken
kill "$helper" "$other" 2> /dev/null
judge taken '^STOP .*somebody touched'

# 4. The link over Wi-Fi goes away while it is dark, and comes back when asked for.
adb connect 127.0.0.1:5555
cut_link() { adb disconnect 127.0.0.1:5555; }
owner "$out/link" 1 & helper=$!
when link '^DARK' cut_link & other=$!
ANDROID_SERIAL=127.0.0.1:5555 AWAY=60 TO="now + 14 minutes" run link
kill "$helper" "$other" 2> /dev/null
adb disconnect 127.0.0.1:5555
judge link '^STOP .*(gone, cable|no longer sees)'

# 5. The order of the borrowed phone, a lock without a PIN: the app keeps the screen lit, nothing is skipped.
adb shell locksettings clear --old "$PIN"
adb shell locksettings set-disabled false
touch /tmp/may-wake
unset ORDER DIM
WAKE=/tmp/may-wake TO="now + 50 minutes" run borrowed
judge borrowed '^RETURN after screen off 600 s'
# Seven ways back, each with a typed message and the sidebar opened and closed; no check failed.
echo "borrowed: $(grep -c '^RETURN.*"arrived":true.*"sidebar":\[[1-9][0-9]*,0\]' "$out/borrowed/control.log") of 7 ways back whole, $(grep -cE '^(RETURN|CHECK).*(FAILED|"failed"|notTyped|notSwiped|"never")' "$out/borrowed/control.log") with a fault"
grep -E '^(RETURN|CHECK|KEYBOARD)' "$out/borrowed/control.log" | cut -c1-330

if [ "$(their_files)" = "$before" ]; then echo "every file of $theirs as before"; else echo "FAIL: files of $theirs changed"; fi
