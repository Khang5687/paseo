#!/usr/bin/env bash
# One exported web app per variant in /tmp/dist/<name>.
set -euo pipefail
(cd packages/app && npx playwright install chromium)
mkdir -p /tmp/dist /tmp/out
for pair in $VARIANTS; do
  name=${pair%%=*}
  git switch --quiet --detach --force "${pair#*=}"
  NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
  (cd packages/app && rm -rf dist && npx expo export --platform web ${EXPORT:-})
  mv packages/app/dist "/tmp/dist/$name"
done
cp /tmp/lab/*-app-speed.mjs packages/app/scripts/
if [[ ${EXTRA:-} == *--trace* ]]; then node /tmp/lab/trace-patch.mjs packages/app/scripts/measure-app-speed.mjs; fi
