#!/usr/bin/env bash
# phone-apk.sh <name>: the checked out commit as an arm64 release app called sh.paseo.speed<name>, with the lab driver in it.
set -euo pipefail
name=$1
lab=$GITHUB_WORKSPACE/labsrc/lab
sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift
npm ci --no-audit --no-fund
NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
cp "$lab/native/driver.js" packages/app/src/speed-driver.js
# Its own name, so that it lives beside the owner's app, and its own link scheme, so that it never answers his links.
node "$lab/native/phone-name.mjs" "$name"
git diff | cat
export APP_VARIANT=development NODE_ENV=production PASEO_WATCHDOG_BUILD=0 JAVA_HOME=$JAVA_HOME_21_X64
cd packages/app
npx expo prebuild --platform android --no-install --clean
cd android
main=$(find app/src/main/java -name MainApplication.kt)
{ grep -m1 '^package' "$main"; cat "$lab/native/SpeedProfile.kt"; } > "$(dirname "$main")/SpeedProfile.kt"
sed -i 's/^    loadReactNative(this)$/    loadReactNative(this)\n    SpeedProfile.start(this)/' "$main"
LABEL=warm node "$lab/native/boot/patch.mjs" "$PWD" "$name"
[[ $name != typ* ]] || node "$lab/note8/keys-patch.mjs" "$PWD"
build() { ./gradlew assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=arm64-v8a,x86_64 -x lintVitalRelease; }
build || { sleep 60; build; }
mkdir -p /tmp/out
cp app/build/outputs/apk/release/app-release.apk "/tmp/out/$name.apk"
"$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2" dump badging "/tmp/out/$name.apk" > "/tmp/out/$name.txt"
grep -E "^package|native-code|application-label:" "/tmp/out/$name.txt"
