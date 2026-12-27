#!/usr/bin/env bash
# The keyboard alone: which one it is, where its keys are, Vietnamese, underlined words, raw touches.
set -uo pipefail
source /tmp/lab/emulator.sh
node /tmp/lab/probe.mjs 2>&1 | tee "$out/probe.log"
