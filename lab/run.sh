#!/usr/bin/env bash
# Seeds one host, then measures every variant in turn, round after round, so a slow minute hits all of them.
set -uo pipefail
out=/tmp/out
npx playwright install chromium > /dev/null || exit 1
daemon=
start() {
  env -u GITHUB_ACTIONS -u CI PASEO_HOME=/tmp/speed-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
    PASEO_NODE_ENV=development PASEO_DICTATION_ENABLED=false PASEO_WEB_UI_ENABLED=true \
    PASEO_WEB_UI_DIST_DIR="/tmp/dist/$1" node packages/server/dist/scripts/supervisor-entrypoint.js >> "$out/daemon.log" 2>&1 &
  daemon=$!
  node packages/app/scripts/seed-app-speed.mjs --url http://127.0.0.1:6812 --projects /tmp/speed-projects --world /tmp/world.json || exit 1
  sleep 5
}
stop() { kill -TERM "$daemon"; wait "$daemon"; }
measure() { # <file> <args...>
  local file=$1; shift
  mkdir -p "$out/$file"
  (cd "$out/$file" && timeout 1500 node "$OLDPWD/packages/app/scripts/measure-app-speed.mjs" --url http://127.0.0.1:6812 --world /tmp/world.json \
    --size "$SIZE" ${ONLY:+--only "$ONLY"} $EXTRA --json "$out/$file.json" "$@") 2>&1 | tee "$out/$file.log"
}
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
nproc; free -g | sed -n 2p; lscpu | grep 'Model name'
first=${names%%$'\n'*}
start "$first"; stop
if [[ $SIZE == shots ]]; then
  start "$first"
  cp /tmp/lab/shots.mjs packages/app/scripts/lab-shots.mjs
  node packages/app/scripts/lab-shots.mjs http://127.0.0.1:6812 /tmp/world.json "$out/shots" 2>&1 | tee "$out/shots.log"
  stop
  exit 0
fi
for round in $(seq "$ROUNDS"); do
  for name in $names; do
    echo "== round $round $name"
    start "$name"
    measure "$name-$round" --runs 1
    stop
  done
done
for name in $names; do
  start "$name"
  echo "== renders $name"
  measure "renders-$name" --runs 1 --renders --cpu 1
  echo "== profile $name"
  measure "profile-$name" --runs 1 --profile "$out/profile-$name"
  stop
done
node /tmp/lab/table.mjs "$out" $names | tee "$out/table.md"
