#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh): a hard flick of the wheel in a long chat.
PICTURES=0 node lab/gpui/measure.mjs clean "$RUNNER_TEMP/seed.json" "$OUT"
node lab/gpui/measure.mjs jump "$RUNNER_TEMP/seed.json" "$OUT"
