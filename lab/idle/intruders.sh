#!/usr/bin/env bash
# Rehearsal on an emulator: another app comes to the front at the worst moment, once per kind of input. The run must
# end there, and that app must get nothing. intruders.sh <apks> <built checkout> <out>
set -uo pipefail
here=$(dirname "$(realpath "$0")")
front() { adb shell dumpsys window | grep -E "mCurrentFocus=|mFocusedApp=" | grep -v =null | tr -s ' \r\n' ' '; }
verdict() {
  log=$3/$1/control.log
  after=$(sed -n '/^INTRUDER/,$p' "$log" | grep -c '^INPUT.*SENT 1' || true)
  shown=$(front)
  adb exec-out screencap -p > "$3/$1-other-app.png"
  if grep '^STOP' "$log" | grep -qE "$5" && [ "$2" -ge "$after" ] && [[ $shown == *"$4"* ]] && grep -q '^CLEAN' "$3/$1.log"; then said=PASS; else said=FAIL; fi
  echo "INTRUDER $1: $said, sent after it came: $after, $(grep -m1 '^STOP' "$log" | cut -c1-230)"
  echo "   in front at the end: $shown"
  echo "   $(grep -E 'no key sent|asleep on Home|CLEAN' "$3/$1.log" | cut -c1-160 | tr '\n' ';')"
  adb shell "am force-stop com.android.settings; input keyevent HOME"
  sleep 3
}
for moment in tap swipe text key idle enter overlay finger memory; do
  least=1100; [ "$moment" = memory ] && least=99999
  LEAST_MB=$least INTRUDER=$moment BUILDS=after bash "$here/phone-hour.sh" "$ANDROID_SERIAL" "$1" "$2" "$3/$moment" > "$3/$moment.log" 2>&1
  other=com.android.settings/
  reason="nothing sent to the other one NOT OURS .*com.android.settings/"
  [ "$moment" = idle ] && reason="not in front any more NOT OURS .*com.android.settings/"
  [ "$moment" = enter ] && reason="somebody uses the phone.*com.android.settings/"
  # The app is gone from under the finger, nothing else came.
  [ "$moment" = finger ] && other=mFocusedApp && reason="somebody touched the phone"
  [ "$moment" = memory ] && other=mFocusedApp && reason="guard on the phone, GUARD END memory"
  # The volume bar never comes to the front, so the end may send the phone to sleep from our own app.
  [ "$moment" = overlay ] && other=mFocusedApp && reason="something else lies over our app there .*Volume"
  # Of the words, the pieces before it came did go into our app: those are in the one line that says NOT OURS.
  sent=0; [ "$moment" = text ] && sent=1 && reason="nothing sent to the other one SENT 1 SENT 2 SENT 3 NOT OURS .*com.android.settings/"
  verdict "$moment" "$sent" "$3" "$other" "$reason"
  rm -rf "$3/$moment/home" "$3/$moment/projects"
done
# Somebody takes the phone at a time the script knows nothing about.
( sleep 150; echo "taken at $(date -u +%T)"; adb shell am start -a android.settings.SETTINGS ) > "$3/taken.txt" 2>&1 &
BUILDS=after bash "$here/phone-hour.sh" "$ANDROID_SERIAL" "$1" "$2" "$3/any" > "$3/any.log" 2>&1
cat "$3/taken.txt"
verdict any 99 "$3" com.android.settings/ "com.android.settings/"
rm -rf "$3/any/home" "$3/any/projects"
