#!/usr/bin/env bash
set -uo pipefail
names=$(for pair in $VARIANTS; do echo "${pair%%=*}"; done)
first=${names%%$'\n'*}
{ nproc; free -g | sed -n 2p; lscpu | grep 'Model name'; } | tee /tmp/out/machine.txt
cd "/tmp/v/$first"
timeout "${LIMIT:-12000}" node lab-run/web.mjs $names 2>&1 | tee /tmp/out/web.log
node lab-run/report.mjs /tmp/out/web.json | tee /tmp/out/table.md
cat /tmp/out/table.md >> "$GITHUB_STEP_SUMMARY"
