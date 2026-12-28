#!/usr/bin/env bash
# One APK per variant in /tmp/apk/<name>.apk: the base app with that variant's JS and the driver in it.
set -euo pipefail
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
keytool -genkeypair -keystore /tmp/lab.keystore -storepass android -keypass android \
  -alias lab -dname CN=lab -keyalg RSA -validity 1000
for pair in $VARIANTS; do
  name=${pair%%=*}
  git switch --quiet --detach --force "${pair#*=}"
  NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
  cp /tmp/lab/driver.js packages/app/src/lab-driver.js
  cp /tmp/lab/lab-skin.ts packages/app/src/skins/lab-skin.ts
  bash /tmp/lab/skin-on.sh
  # The emulator says it has a keyboard; a phone has none.
  sed -i 's/read: getHardwareKeyboardPresent,/read: () => false,/' packages/app/src/keyboard/internal/presence.ts
  grep -n 'read: () => false' packages/app/src/keyboard/internal/presence.ts
  sed -i '0,/install-early";/s//install-early";\nimport ".\/src\/lab-driver";/' packages/app/index.ts
  grep -n 'lab-driver' packages/app/index.ts
  dir=/tmp/bundle/$name
  mkdir -p "$dir/assets" "$dir/res"
  (cd packages/app && APP_VARIANT=development NODE_ENV=production PASEO_WATCHDOG_BUILD=0 npx expo export:embed \
    --platform android --dev false --minify false --entry-file index.ts --bundle-output "$dir/index.js" --assets-dest "$dir/res")
  node_modules/hermes-compiler/hermesc/linux64-bin/hermesc -w -O -emit-binary \
    -out "$dir/assets/index.android.bundle" "$dir/index.js"
  cp /tmp/apk/base.apk "$dir/raw.apk"
  (cd "$dir" && zip -q -0 raw.apk assets/index.android.bundle)
  "$tools/zipalign" -f -p 4 "$dir/raw.apk" "/tmp/apk/$name.apk"
  "$tools/apksigner" sign --ks /tmp/lab.keystore --ks-pass pass:android "/tmp/apk/$name.apk"
done
ls -la /tmp/apk
