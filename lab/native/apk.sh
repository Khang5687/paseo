#!/usr/bin/env bash
# The Android app once, for the emulator's processor. Only its JS differs between variants (bundle.sh).
set -euo pipefail
first=${VARIANTS%% *}
sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift
df -h / | tail -1
git switch --quiet --detach --force "${first#*=}"
NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
(cd packages/react-native-enriched-markdown && npm run postinstall)
export APP_VARIANT=development NODE_ENV=production JAVA_HOME=$JAVA_HOME_21_X64
cd packages/app
npx expo prebuild --platform android --no-install --clean
cd android
./gradlew assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=x86_64 -x lintVitalRelease
mkdir -p /tmp/apk
cp app/build/outputs/apk/release/app-release.apk /tmp/apk/base.apk
ls -la /tmp/apk
