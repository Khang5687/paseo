#!/usr/bin/env bash
# What the held Mac does now (lab/gpui/session.sh).
export PICTURES=1
node lab/gpui/measure.mjs calibrate "$RUNNER_TEMP/seed.json" "$OUT"
