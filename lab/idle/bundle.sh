#!/usr/bin/env bash
# /tmp/apk/<name>.apk per variant: the base app with that variant's JS. A name that starts with "rec" gets the recorder.
set -euo pipefail
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
[ -f /tmp/lab.keystore ] || keytool -genkeypair -keystore /tmp/lab.keystore -storepass android -keypass android \
  -alias lab -dname CN=lab -keyalg RSA -validity 1000
for pair in $VARIANTS; do
  name=${pair%%=*}
  git switch --quiet --detach --force "${pair#*=}"
  NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
  cp /tmp/lab/idle/wakes.js packages/app/src/lab-wakes.js
  [[ $name != rec* ]] || sed -i 's/const RECORD = false/const RECORD = true/' packages/app/src/lab-wakes.js
  sed -i '0,/install-early";/s//install-early";\nimport ".\/src\/lab-wakes";/' packages/app/index.ts
  grep -n 'lab-wakes' packages/app/index.ts
  sed -i 's/"sh\.paseo\.debug"/"sh.paseo.lab"/; s/"Paseo Debug"/"Paseo Lab"/' packages/app/app.config.js
  rm -rf "/tmp/bundle/$name"
  mkdir -p "/tmp/bundle/$name/assets" "/tmp/bundle/$name/res"
  (cd packages/app && APP_VARIANT=development PASEO_WATCHDOG_BUILD=0 NODE_ENV=production npx expo export:embed --platform android \
    --dev false --minify false --entry-file index.ts --bundle-output "/tmp/bundle/$name/index.js" --assets-dest "/tmp/bundle/$name/res")
  node_modules/hermes-compiler/hermesc/linux64-bin/hermesc -w -O -emit-binary \
    -out "/tmp/bundle/$name/assets/index.android.bundle" "/tmp/bundle/$name/index.js"
  native=/tmp/native/$name.apk
  [ -f "$native" ] || native=/tmp/apk/base.apk
  cp "$native" "/tmp/bundle/$name/raw.apk"
  (cd "/tmp/bundle/$name" && zip -q -0 raw.apk assets/index.android.bundle)
  "$tools/zipalign" -f -p 4 "/tmp/bundle/$name/raw.apk" "/tmp/apk/$name.apk"
  "$tools/apksigner" sign --ks /tmp/lab.keystore --ks-pass pass:android "/tmp/apk/$name.apk"
  git checkout --quiet -- packages/app/index.ts packages/app/app.config.js
  rm packages/app/src/lab-wakes.js
done
ls -la /tmp/apk
