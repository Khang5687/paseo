#!/usr/bin/env bash
# Types and unit tests of the two plugins, against the plugin package of the last variant's commit.
set -euo pipefail
last=${VARIANTS##* }
git switch --quiet --detach --force "${last#*=}"
npm ci --no-audit --no-fund --ignore-scripts
NODE_OPTIONS="--import $PWD/scripts/tsc-no-check.mjs" node scripts/fork-prepare.mjs
kit=$PWD/packages
# The post card's tests look for the send card and for agent-home's own script where they are on a real machine.
mkdir -p /tmp/t/paseo-plugins /tmp/t/libexec "$HOME/working/projects/chatbridge"
cp /tmp/lab/agent-home-post /tmp/t/libexec/
cp -r /tmp/lab/post-card /tmp/t/paseo-plugins/post-card
cp -r /tmp/lab/chatbridge-approve "$HOME/working/projects/chatbridge/paseo-plugin"
mkdir -p "$HOME/working/projects/chatbridge/wa" && cp /tmp/lab/send.go "$HOME/working/projects/chatbridge/wa/"
status=0
for dir in /tmp/t/paseo-plugins/post-card "$HOME/working/projects/chatbridge/paseo-plugin"; do
  cd "$dir"
  npm install --no-audit --no-fund --no-package-lock --legacy-peer-deps
  rm -rf node_modules/@getpaseo/plugin/dist node_modules/@getpaseo/protocol
  cp -r "$kit/plugin/dist" node_modules/@getpaseo/plugin/dist
  ln -s "$kit/protocol" node_modules/@getpaseo/protocol
  echo "== $dir types"; npx tsc --noEmit && echo "types OK" || status=1
  # Needs the chat command itself, which is not here.
  rm -f server/end-to-end.test.ts
  echo "== $dir tests"; npm test || status=1
done
exit $status
