#!/usr/bin/env bash
# One iPhone simulator app per variant in /tmp/apps/<name>.app: its own native code, its JS and the driver.
set -euo pipefail
lab=/tmp/lab/native
mkdir -p /tmp/apps /tmp/out /tmp/native-apps
for pair in $VARIANTS; do
  name=${pair%%=*}
  sha=${pair#*=}
  git checkout --quiet -- .
  git switch --quiet --detach --force "$sha"
  NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
  export APP_VARIANT=development SKIP_BUNDLING=1
  native=/tmp/native-apps/$sha.app
  if [ ! -d "$native" ]; then
    node packages/react-native-enriched-markdown/postinstall.mjs
    cp $lab/ios/ENRMLab.mm packages/react-native-enriched-markdown/ios/ENRMLab.mm
    (cd packages/app && NODE_ENV=production node ../../scripts/fork-ios-prebuild.mjs lab "$(xcodebuild -version)")
    cd packages/app/ios
    workspace=$(ls -d *.xcworkspace | head -1)
    defaults write com.apple.dt.XCBuild IgnoreFileSystemDeviceInodeChanges -bool YES
    if ! NODE_ENV=production xcodebuild -workspace "$workspace" -scheme "${workspace%.xcworkspace}" \
      -configuration Release -sdk iphonesimulator -destination "generic/platform=iOS Simulator" \
      -derivedDataPath /tmp/derived ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGN_IDENTITY=- \
      COMPILATION_CACHE_ENABLE_CACHING=YES COMPILATION_CACHE_CAS_PATH="$HOME/Library/Caches/fork-xcode" \
      build > /tmp/out/xcodebuild.log 2>&1 < /dev/null; then
      grep -E "error:|error " /tmp/out/xcodebuild.log | head -40
      tail -60 /tmp/out/xcodebuild.log
      exit 1
    fi
    cd ../../..
    cp -R /tmp/derived/Build/Products/Release-iphonesimulator/*.app "$native"
    rm packages/react-native-enriched-markdown/ios/ENRMLab.mm
  fi
  cp $lab/driver.js packages/app/src/speed-driver.js
  node -e '
    const fs = require("fs"), file = "packages/app/index.ts";
    const old = fs.readFileSync(file, "utf8"), next = old.replace(/(install-early";)/, "$1\nimport \"./src/speed-driver\";");
    if (next === old) throw new Error("no place for the driver");
    fs.writeFileSync(file, next);'
  rm -rf /tmp/js
  mkdir -p /tmp/js/res
  (cd packages/app && NODE_ENV=production PASEO_WATCHDOG_BUILD=0 npx expo export:embed --platform ios --dev false \
    --minify false --entry-file index.ts --bundle-output /tmp/js/index.js --assets-dest /tmp/js/res)
  rm -rf "/tmp/apps/$name.app"
  cp -R "$native" "/tmp/apps/$name.app"
  node_modules/hermes-compiler/hermesc/osx-bin/hermesc -w -O -emit-binary \
    -out "/tmp/apps/$name.app/main.jsbundle" /tmp/js/index.js
  rm -rf "/tmp/apps/$name.app/assets"
  cp -R /tmp/js/res/assets "/tmp/apps/$name.app/assets"
  codesign --force --sign - --preserve-metadata=entitlements "/tmp/apps/$name.app"
  git checkout --quiet -- packages/app/index.ts
  rm packages/app/src/speed-driver.js
done
ls -la /tmp/apps
