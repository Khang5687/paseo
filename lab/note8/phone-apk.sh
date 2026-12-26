#!/usr/bin/env bash
# phone-apk.sh <name>: the checked out commit as a release app called sh.paseo.speed<name>, with driver.js in it.
set -euo pipefail
name=$1
lab=/tmp/lab/note8
sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift
npm ci --no-audit --no-fund
NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
cp "$lab/driver.js" packages/app/src/speed-driver.js
node "$lab/phone-name.mjs" "$name"
git diff -- packages/app | cat
export APP_VARIANT=development NODE_ENV=production PASEO_WATCHDOG_BUILD=0 JAVA_HOME=$JAVA_HOME_21_X64
cd packages/app
npx expo prebuild --platform android --no-install --clean
cd android
build() { ./gradlew assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=arm64-v8a,x86_64 -x lintVitalRelease; }
# A download from Gradle's servers fails now and then.
build || { sleep 60; build; }
mkdir -p /tmp/out
cp app/build/outputs/apk/release/app-release.apk "/tmp/out/speed$name.apk"
"$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/aapt2" dump badging "/tmp/out/speed$name.apk" > "/tmp/out/speed$name.txt"
grep -E "^package|native-code|application-label:|launchable" "/tmp/out/speed$name.txt"
sha256sum "/tmp/out/speed$name.apk"
