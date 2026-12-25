#!/usr/bin/env bash
# One APK per variant in /tmp/apk/<name>.apk: the base app with that variant's JS and the driver in it.
set -euo pipefail
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
[ -f /tmp/lab.keystore ] || keytool -genkeypair -keystore /tmp/lab.keystore -storepass android -keypass android \
  -alias lab -dname CN=lab -keyalg RSA -validity 1000
for pair in $VARIANTS; do
  name=${pair%%=*}
  git switch --quiet --detach --force "${pair#*=}"
  NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
  cp /tmp/lab/native/driver.js packages/app/src/speed-driver.js
  [[ $LABEL != *floor* && $LABEL != *copyfirst* && $LABEL != *stillmem* ]] || sed -i 's/const FLOOR = false/const FLOOR = true/' packages/app/src/speed-driver.js
  [[ $name == mark* ]] && node /tmp/lab/native/marks.mjs
  # A build called prof... has React's own timings in it: for finding causes, not for timing the app.
  export PASEO_WATCHDOG_BUILD=0
  if [[ $name == prof* ]]; then
    export PASEO_WATCHDOG_BUILD=1
    sed -i 's/const PROFILE = false/const PROFILE = true/' packages/app/src/speed-driver.js
  fi
  if [[ $name == *-empty ]]; then
    # Our whole native app with one line of text as its JavaScript.
    cat > packages/app/index.ts <<'JS'
import { createElement } from "react";
import { AppRegistry, Text } from "react-native";
AppRegistry.registerComponent("main", () => () => createElement(Text, { style: { marginTop: 200 } }, "Hello"));
JS
  else
    sed -i '0,/install-early";/s//install-early";\nimport ".\/src\/speed-driver";/' packages/app/index.ts
    grep -n 'speed-driver' packages/app/index.ts
  fi
  rm -rf "/tmp/bundle/$name"
  mkdir -p "/tmp/bundle/$name/assets" "/tmp/bundle/$name/res"
  (cd packages/app && APP_VARIANT=development NODE_ENV=production npx expo export:embed --platform android --dev false \
    --minify false --entry-file index.ts --bundle-output "/tmp/bundle/$name/index.js" --assets-dest "/tmp/bundle/$name/res" \
    --sourcemap-output "/tmp/bundle/$name/index.js.map")
  # now-mod: every module says how long it took to load.
  if [[ $name == *-mod ]]; then
    mkdir -p /tmp/out
    node /tmp/lab/native/modtimes.mjs "/tmp/bundle/$name/index.js" "/tmp/bundle/$name/index.js.map" "/tmp/out/$name.modules.json"
  fi
  node_modules/hermes-compiler/hermesc/linux64-bin/hermesc -w -O -emit-binary -output-source-map \
    -out "/tmp/bundle/$name/assets/index.android.bundle" "/tmp/bundle/$name/index.js"
  if [[ $name == prof* ]]; then
    mkdir -p /tmp/out
    gzip -c "/tmp/bundle/$name/index.js.map" > "/tmp/out/$name.metro.map.gz"
    gzip -c "/tmp/bundle/$name/assets/index.android.bundle.map" > "/tmp/out/$name.hermes.map.gz"
  fi
  # A run called own... has an app per name, because their native code differs. up-write and profup run in the app of up.
  app=${name#prof}
  own=/tmp/apk/base-${app%%-*}.apk
  if [ -f "$own" ]; then cp "$own" "/tmp/bundle/$name/raw.apk"; else cp /tmp/apk/base.apk "/tmp/bundle/$name/raw.apk"; fi
  (cd "/tmp/bundle/$name" && zip -q -0 raw.apk assets/index.android.bundle)
  # now-ahead: a list of the app's own Java code in the app, which Android 15 and later compiles at the install.
  if [[ $name == *-ahead ]]; then
    printf 'HSPL**->**(**)**\nL**;\n' > /tmp/rules.txt
    mkdir -p "/tmp/bundle/$name/assets/art-profile"
    "$ANDROID_HOME/cmdline-tools/latest/bin/profgen" bin /tmp/rules.txt -a "/tmp/bundle/$name/raw.apk" \
      -o "/tmp/bundle/$name/assets/art-profile/baseline.prof" -pf v0_1_5_s
    ls -la "/tmp/bundle/$name/assets/art-profile"
    (cd "/tmp/bundle/$name" && zip -q -0 raw.apk assets/art-profile/baseline.prof)
  fi
  "$tools/zipalign" -f -p 4 "/tmp/bundle/$name/raw.apk" "/tmp/apk/$name.apk"
  "$tools/apksigner" sign --ks /tmp/lab.keystore --ks-pass pass:android "/tmp/apk/$name.apk"
  git checkout --quiet -- packages/app/index.ts
  rm packages/app/src/speed-driver.js
done
ls -la /tmp/apk
