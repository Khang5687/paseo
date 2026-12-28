#!/usr/bin/env bash
# Rehearsal only: builds the stand-in for Google Play's question and puts it on the emulator.
set -euo pipefail
cd "$(dirname "$(realpath "$0")")"
work=$(mktemp -d)
tools=$(ls -d "$ANDROID_HOME"/build-tools/[0-9]* | sort -V | tail -1)
jar=$(ls "$ANDROID_HOME"/platforms/android-*/android.jar | sort -V | tail -1)
javac --release 11 -cp "$jar" -d "$work/classes" PlayProtectDialogsActivity.java
"$tools/d8" --min-api 30 --lib "$jar" --output "$work" $(find "$work/classes" -name '*.class')
"$tools/aapt2" link -I "$jar" --manifest AndroidManifest.xml -o "$work/standin.apk"
(cd "$work" && zip -q standin.apk classes.dex)
"$tools/zipalign" 4 "$work/standin.apk" "$work/aligned.apk"
keytool -genkeypair -keystore "$work/key" -storepass android -alias a -keyalg RSA -dname CN=a -validity 100 2> /dev/null
"$tools/apksigner" sign --ks "$work/key" --ks-pass pass:android "$work/aligned.apk"
adb install "$work/aligned.apk"
rm -rf "$work"
