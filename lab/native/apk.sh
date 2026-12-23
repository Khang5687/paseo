#!/usr/bin/env bash
# The Android app once, for the emulator's processor. Only its JS differs between variants (bundle.sh).
set -euo pipefail
first=${VARIANTS%% *}
sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift
df -h / | tail -1
git switch --quiet --detach --force "${first#*=}"
npm ci --no-audit --no-fund
NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs

export APP_VARIANT=development NODE_ENV=production JAVA_HOME=$JAVA_HOME_21_X64
cd packages/app
npx expo prebuild --platform android --no-install --clean
cd android
main=$(find app/src/main/java -name MainApplication.kt)
{ grep -m1 '^package' "$main"; cat /tmp/lab/native/SpeedProfile.kt; } > "$(dirname "$main")/SpeedProfile.kt"
sed -i 's/^    loadReactNative(this)$/    loadReactNative(this)\n    SpeedProfile.start(this)/' "$main"
grep -n SpeedProfile "$main"
build() {
  ./gradlew assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=x86_64 -x lintVitalRelease
}
# A download from Gradle's servers fails now and then.
build || { sleep 60; build; }
mkdir -p /tmp/apk
cp app/build/outputs/apk/release/app-release.apk /tmp/apk/base.apk
# The same app with Reanimated's settled values handed back to React, for variants named *flag*.
sed -i 's/"FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS": false/"FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS": true/' ../package.json
build
cp app/build/outputs/apk/release/app-release.apk /tmp/apk/base-flag.apk
cmp /tmp/apk/base.apk /tmp/apk/base-flag.apk && { echo "the switch changed nothing"; exit 1; }
ls -la /tmp/apk
