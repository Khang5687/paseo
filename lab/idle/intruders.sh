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
wanted() { [[ " ${MOMENTS:-tap swipe text key idle enter overlay box memory play playother playwords end any} " == *" $1 "* ]]; }
# "finger" only on its own, as the last of all: the emulator's finger counts as a pen, and from then on Google's
# keyboard lays "Try out your stylus" over the app.
for moment in tap swipe text key idle enter overlay box memory finger; do
  wanted "$moment" || continue
  least=1100; [ "$moment" = memory ] && least=99999
  LEAST_MB=$least INTRUDER=$moment BUILDS=after bash "$here/phone-hour.sh" "$ANDROID_SERIAL" "$1" "$2" "$3/$moment" > "$3/$moment.log" 2>&1
  other=com.android.settings/
  reason="nothing sent to the other one NOT OURS .*com.android.settings/"
  [ "$moment" = box ] && reason="something else lies over our text box, no key .*com.android.settings/"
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
# Google Play's question, played by an app of ours (standin). Only "Don't send", only about our app.
export PLAY=sh.paseo.standin PLAY_TAP=yes
over="STOP (the time is over|.*GUARD END time)"
for moment in play playother playwords end; do
  wanted "$moment" || continue
  adb logcat -c
  to="now + 60 minutes"
  # These two run into the end of the hour, with our app in front.
  case $moment in play | end) to="now + 14 minutes" ;; esac
  TO=$to INTRUDER=$moment BUILDS=after bash "$here/phone-hour.sh" "$ANDROID_SERIAL" "$1" "$2" "$3/$moment" > "$3/$moment.log" 2>&1
  buttons=$(adb logcat -d -s STANDIN:I | grep -oP 'BUTTON \K.*' | tr -d '\r' | tr '\n' ';')
  grep '^PLAY ' "$3/$moment/control.log"
  echo "   buttons that got a finger: ${buttons:-none}"
  other=$PLAY/
  reason="not that question about our app, no tap"
  [ "$moment" = play ] && other=mFocusedApp && reason=$over
  [ "$moment" = end ] && other=com.android.settings/ && reason=$over
  wanted=""; [ "$moment" = play ] && wanted="Don't send;"
  [ "$buttons" = "$wanted" ] || echo "   FAIL: wanted ${wanted:-none}"
  verdict "$moment" 999 "$3" "$other" "$reason"
  adb shell am force-stop "$PLAY"
  rm -rf "$3/$moment/home" "$3/$moment/projects"
done
unset PLAY
wanted any || exit 0
# Somebody takes the phone at a time the script knows nothing about.
( sleep 150; echo "taken at $(date -u +%T)"; adb shell am start -a android.settings.SETTINGS ) > "$3/taken.txt" 2>&1 &
BUILDS=after bash "$here/phone-hour.sh" "$ANDROID_SERIAL" "$1" "$2" "$3/any" > "$3/any.log" 2>&1
cat "$3/taken.txt"
verdict any 99 "$3" com.android.settings/ "com.android.settings/"
rm -rf "$3/any/home" "$3/any/projects"
