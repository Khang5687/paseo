#!/usr/bin/env bash
# The test folder app, without Gradle: /tmp/cloud.apk. Runs after bundle.sh, which makes the lab's throwaway key.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
platform=$(ls -d "$ANDROID_HOME"/platforms/android-3[4-9]* | sort -V | tail -1)/android.jar
rm -rf /tmp/cloud && mkdir -p /tmp/cloud/classes
"$JAVA_HOME_21_X64/bin/javac" --release 17 -cp "$platform" -d /tmp/cloud/classes "$here"/src/lab/cloud/*.java
"$tools/d8" --min-api 29 --lib "$platform" --output /tmp/cloud $(find /tmp/cloud/classes -name '*.class')
"$tools/aapt2" link -o /tmp/cloud/raw.apk -I "$platform" --manifest "$here/AndroidManifest.xml"
(cd /tmp/cloud && zip -q raw.apk classes.dex)
"$tools/zipalign" -f -p 4 /tmp/cloud/raw.apk /tmp/cloud.apk
"$tools/apksigner" sign --ks /tmp/lab.keystore --ks-pass pass:android /tmp/cloud.apk
