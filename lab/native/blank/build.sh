#!/usr/bin/env bash
# /tmp/apk/blank.apk: an empty Android app that shows one picture. The floor for any cold start on this machine.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
platform=$(ls -d "$ANDROID_HOME"/platforms/android-3[5-9]* | sort -V | head -1)/android.jar
work=$(mktemp -d)
"$tools/aapt2" link -I "$platform" --manifest "$here/AndroidManifest.xml" -o "$work/raw.apk"
javac -nowarn -source 8 -target 8 -cp "$platform" -d "$work/classes" "$here/MainActivity.java"
"$tools/d8" --release --lib "$platform" --min-api 29 --output "$work" "$work"/classes/lab/blank/*.class
(cd "$work" && jar -uMf raw.apk classes.dex)
"$tools/zipalign" -f -p 4 "$work/raw.apk" "$work/aligned.apk"
[ -f /tmp/lab.keystore ] || keytool -genkeypair -keystore /tmp/lab.keystore -storepass android -keypass android \
  -alias lab -dname CN=lab -keyalg RSA -validity 1000
"$tools/apksigner" sign --ks /tmp/lab.keystore --ks-pass pass:android --out /tmp/apk/blank.apk "$work/aligned.apk"
