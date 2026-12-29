#!/usr/bin/env bash
# The Android app once, from the last variant (native changes go there), for the emulator's processor. Only its JS differs between variants (bundle.sh).
set -euo pipefail
sudo rm -rf /usr/share/dotnet /opt/ghc /usr/local/.ghcup /usr/share/swift
df -h / | tail -1
[[ $LABEL == *own* || $LABEL == *boot* ]] && pairs=$VARIANTS || pairs=${VARIANTS##* }
# "ownlast": one app of this run's own, from the last variant, for all of them.
[[ $LABEL != *ownlast* ]] || pairs=${VARIANTS##* }
mkdir -p /tmp/apk
for pair in $pairs; do
# now-empty has the native code of now.
[[ ${pair%%=*} != *-* || $pairs != *" "* ]] || continue
# Its own shell: NODE_ENV=production of one app would leave tools out of the next install.
(
cd "$GITHUB_WORKSPACE"
git checkout --quiet -- .
git switch --quiet --detach --force "${pair#*=}"
npm ci --no-audit --no-fund
NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs

export APP_VARIANT=development NODE_ENV=production JAVA_HOME=$JAVA_HOME_21_X64
cd packages/app
# A name of its own: sh.paseo.debug is the app on the owner's phone.
[[ $LABEL != idle ]] || { sed -i 's/"sh\.paseo\.debug"/"sh.paseo.lab"/; s/"Paseo Debug"/"Paseo Lab"/' app.config.js; grep -c 'sh\.paseo\.lab' app.config.js; }
# "push": the fork's own Google and Expo project, as in its real app, so that a real push arrives.
if [[ -n ${FORK_GOOGLE_SERVICES:-} ]]; then
  mkdir -p .secrets
  printf '%s' "$FORK_GOOGLE_SERVICES" > .secrets/google-services.debug.json
  printf '%s' "$FORK_EAS_JSON" > .secrets/eas.json
fi
npx expo prebuild --platform android --no-install --clean
cd android
main=$(find app/src/main/java -name MainApplication.kt)
{ grep -m1 '^package' "$main"; cat /tmp/lab/native/SpeedProfile.kt; } > "$(dirname "$main")/SpeedProfile.kt"
{ grep -m1 '^package' "$main"; cat /tmp/lab/native/IdleLoops.kt; } > "$(dirname "$main")/IdleLoops.kt"
sed -i 's/^    loadReactNative(this)$/    loadReactNative(this)\n    SpeedProfile.start(this)\n    IdleLoops.start(this)/' "$main"
grep -n SpeedProfile "$main"
[[ $LABEL != *boot* && $LABEL != *marks* ]] || node /tmp/lab/native/boot/patch.mjs "$PWD" "${pair%%=*}"
build() {
  ./gradlew assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=x86_64 -x lintVitalRelease
}
# A download from Gradle's servers fails now and then.
build || { sleep 60; build; }
cp app/build/outputs/apk/release/app-release.apk /tmp/apk/base.apk
cp /tmp/apk/base.apk "/tmp/apk/base-${pair%%=*}.apk"
# The short names R8 gave the app's classes, and the real ones.
cp app/build/outputs/mapping/release/mapping.txt "/tmp/apk/mapping-${pair%%=*}.txt" || true
# The native libraries with their names still in them, for the native profile.
mkdir -p /tmp/apk/symbols
find app/build/intermediates/merged_native_libs -name '*.so' -path '*x86_64*' -exec cp -n {} /tmp/apk/symbols/ \;
cd "$GITHUB_WORKSPACE"
rm -rf packages/app/android
)
done
[[ $LABEL != *boot* ]] || bash /tmp/lab/native/blank/build.sh
[[ $LABEL != *warm* ]] || bash /tmp/lab/native/blank/expo.sh
ls -laS /tmp/apk/symbols | head -20
ls -la /tmp/apk
