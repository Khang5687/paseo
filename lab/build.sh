#!/usr/bin/env bash
# build.sh web|android: one built tree per variant in /tmp/v/<name> for its host, and its web app in /tmp/dist/<name>
# or its Android app in /tmp/apk/<name>.apk.
set -euo pipefail
kind=$1
mkdir -p /tmp/v /tmp/dist /tmp/apk /tmp/homes /tmp/out
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
if [[ $kind == android ]]; then
  keytool -genkeypair -keystore /tmp/lab.keystore -storepass android -keypass android \
    -alias lab -dname CN=lab -keyalg RSA -validity 1000
fi

android_app() {
  local name=$1 dir=/tmp/bundle/$1
  cp /tmp/lab/driver.js packages/app/src/lab-driver.js
  if [[ ${MODE:-} == probe* ]]; then
    node /tmp/lab/patch-probe.mjs
    # The driver loads it first of all.
    { echo 'import "./lab-probe";'; cat /tmp/lab/driver.js; } > packages/app/src/lab-driver.js
    cp /tmp/lab/probe.js packages/app/src/lab-probe.js
  fi
  sed -i '0,/install-early";/s//install-early";\nimport ".\/src\/lab-driver";/' packages/app/index.ts
  grep -n 'lab-driver' packages/app/index.ts
  mkdir -p "$dir/assets" "$dir/res"
  (cd packages/app && APP_VARIANT=development NODE_ENV=production PASEO_WATCHDOG_BUILD=0 npx expo export:embed \
    --platform android --dev false --minify false --entry-file index.ts --bundle-output "$dir/index.js" --assets-dest "$dir/res")
  node_modules/hermes-compiler/hermesc/linux64-bin/hermesc -w -O -emit-binary \
    -out "$dir/assets/index.android.bundle" "$dir/index.js"
  cp /tmp/apk-base/base.apk "$dir/raw.apk"
  (cd "$dir" && zip -q -0 raw.apk assets/index.android.bundle)
  "$tools/zipalign" -f -p 4 "$dir/raw.apk" "/tmp/apk/$name.apk"
  "$tools/apksigner" sign --ks /tmp/lab.keystore --ks-pass pass:android "/tmp/apk/$name.apk"
  git checkout --quiet -- packages/app/index.ts
  rm -f packages/app/src/lab-driver.js packages/app/src/lab-probe.js
  git checkout --quiet -- packages/app/src
}

for pair in $VARIANTS; do
  name=${pair%%=*}
  git switch --quiet --detach --force "${pair#*=}"
  NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
  if [[ $kind == android ]]; then
    android_app "$name"
  else
    (cd packages/app && rm -rf dist && npx expo export --platform web)
    mv packages/app/dist "/tmp/dist/$name"
  fi
  # Hard links: the next build removes its old files first, so it cannot change these.
  cp -al . "/tmp/v/$name"
  rm -rf "/tmp/v/$name/.git"
  cp -r /tmp/lab "/tmp/v/$name/lab-run"
done
df -h / | tail -1
