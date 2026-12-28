#!/usr/bin/env bash
# The Android app once, for the emulator's processor. bundle.sh puts each variant's JS in it.
set -euo pipefail
df -h / | tail -1
first=${VARIANTS%% *}
mkdir -p /tmp/apk
git switch --quiet --detach --force "${first#*=}"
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
cp app/build/outputs/apk/release/app-release.apk /tmp/apk/base.apk
# Metro must not read the native project.
mv "$GITHUB_WORKSPACE/packages/app/android" /tmp/android-project
