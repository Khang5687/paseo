#!/usr/bin/env bash
# /tmp/apk/expo.apk: a new, empty Expo app with one line of text. What React Native itself costs at a start on this machine.
set -euo pipefail
export NODE_ENV=production JAVA_HOME=$JAVA_HOME_21_X64
work=$(mktemp -d)
cd "$work"
npx --yes create-expo-app@latest lab --template blank@sdk-57 --no-install
cd lab
node -e '
const fs = require("node:fs");
const app = JSON.parse(fs.readFileSync("app.json", "utf8"));
app.expo.android = { ...app.expo.android, package: "lab.expo" };
fs.writeFileSync("app.json", JSON.stringify(app));'
npm install --no-audit --no-fund
npx expo prebuild --platform android --no-install --clean
cd android
node /tmp/lab/native/boot/patch.mjs "$PWD" expo
build() {
  ./gradlew assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=x86_64 -x lintVitalRelease
}
build || { sleep 60; build; }
cp app/build/outputs/apk/release/app-release.apk /tmp/apk/expo.apk
grep '"version"' ../node_modules/react-native/package.json
