#!/usr/bin/env bash
# One APK per variant: the base app with that variant's JavaScript, set to find the host on localhost:6812.
set -euo pipefail
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
[ -f /tmp/lab.keystore ] || keytool -genkeypair -keystore /tmp/lab.keystore -storepass android -keypass android \
  -alias lab -dname CN=lab -keyalg RSA -validity 1000
for pair in $VARIANTS; do
  name=${pair%%=*}
  git checkout --quiet -- .
  git switch --quiet --detach --force "${pair#*=}"
  NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
  mkdir -p "/tmp/bundle/$name/assets" "/tmp/bundle/$name/res"
  (cd packages/app && APP_VARIANT=development NODE_ENV=production EXPO_PUBLIC_LOCAL_DAEMON=localhost:6812 \
    npx expo export:embed --platform android --dev false --minify false --reset-cache --entry-file index.ts \
    --bundle-output "/tmp/bundle/$name/index.js" --assets-dest "/tmp/bundle/$name/res")
  node_modules/hermes-compiler/hermesc/linux64-bin/hermesc -w -O -emit-binary \
    -out "/tmp/bundle/$name/assets/index.android.bundle" "/tmp/bundle/$name/index.js"
  cp /tmp/apk/base.apk "/tmp/bundle/$name/raw.apk"
  (cd "/tmp/bundle/$name" && zip -q -0 raw.apk assets/index.android.bundle)
  "$tools/zipalign" -f -p 4 "/tmp/bundle/$name/raw.apk" "/tmp/apk/$name.apk"
  "$tools/apksigner" sign --ks /tmp/lab.keystore --ks-pass pass:android "/tmp/apk/$name.apk"
done
# The checkout stays on the last variant: the host and its client run from it.
