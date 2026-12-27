# Sourced: a booted Pixel with root, in Vietnamese, at 360x792.
out=/tmp/out
mkdir -p "$out"
export PATH=$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
# A mode that starts with 16 runs on Android 16.
api=35
case "${LAB:-}" in 16*) api=36; export LAB=${LAB#16} ;; esac
image="system-images;android-$api;google_apis;x86_64"
yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "emulator" "$image" > /dev/null
export ANDROID_AVD_HOME=/tmp/avd
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n lab -k "$image" -d pixel_7 > /dev/null
emulator -avd lab -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 4096 -cores 3 \
  > "$out/emulator.log" 2>&1 &
booted() { timeout 400 adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done'; }
booted || exit 1
adb root
sleep 3
adb wait-for-device
# Gboard takes its languages from the phone's, so this must come before its first start.
case "${LAB:-}" in en* | he*) locale=en-US ;; *) locale=vi-VN ;; esac
adb shell "setprop persist.sys.locale $locale; setprop sys.boot_completed 0; stop; sleep 3; start"
booted || exit 1
{ adb shell getprop ro.build.fingerprint; adb shell "aflags list | grep -i refactor_insets_controller; dumpsys package com.google.android.inputmethod.latin | grep -m1 versionName"; } | tee "$out/phone.txt"
adb shell settings put global hide_error_dialogs 1
sleep 40
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null
adb shell settings put global package_verifier_enable 0
adb shell svc power stayon true
adb shell wm dismiss-keyguard
adb shell wm size 1080x2376
adb shell wm density 480
adb shell settings put secure show_ime_with_hard_keyboard 1
adb shell settings put secure stylus_handwriting_enabled 0
gcc -static -O2 -o /tmp/taps /tmp/lab/taps.c
adb push /tmp/taps /data/local/tmp/taps
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
  adb shell settings get global $scale
done
# HeliBoard keeps the last word unfinished and underlined, whatever the field.
case "${LAB:-}" in he*)
  curl -sfL -o /tmp/heli.apk https://github.com/Helium314/HeliBoard/releases/download/v4.2/HeliBoard_4.2-release.apk
  adb install /tmp/heli.apk
  adb shell ime enable helium314.keyboard/.latin.LatinIME
  adb shell ime set helium314.keyboard/.latin.LatinIME ;;
esac
