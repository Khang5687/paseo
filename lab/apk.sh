#!/usr/bin/env bash
# The Android app once, for the emulator's processor. build.sh puts each variant's JS in it.
set -euo pipefail
sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift
mkdir -p /tmp/apk-base
# The restored node_modules lacks what the postinstall scripts fetch for the native code.
npm ci --no-audit --no-fund
NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
export APP_VARIANT=development NODE_ENV=production JAVA_HOME=$JAVA_HOME_21_X64
cd packages/app
npx expo prebuild --platform android --no-install --clean
cd android
build() {
  ./gradlew assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=x86_64 -x lintVitalRelease
}
# A download from Gradle's servers fails now and then.
build || { sleep 60; build; }
cp app/build/outputs/apk/release/app-release.apk /tmp/apk-base/base.apk
# Metro must not read the native project.
rm -rf "$GITHUB_WORKSPACE/packages/app/android"
