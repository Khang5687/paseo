// Fork-only (Khang5687/paseo): the script that swaps the Mac app for a build downloaded from
// GitHub (fork-github-update.ts, docs/fork-updates.md). The window writes it into
// `$PASEO_HOME/fork-daemon/`, starts it detached, and quits. It cannot live in the app bundle: it
// replaces that bundle, and bash cannot read a file inside app.asar.
//
// Arguments: window pid, new app, installed bundle, the new build's sha, its id, the fork-daemon
// dir. `PASEO_FORK_LAUNCH_TIMEOUT` (seconds, default 120) is how long the new app gets to write
// `launched.json` with its sha; without it the old app goes back. The steps match
// `scripts/fork-update.sh --install`: refuse while anything but a terminal worker runs from the
// bundle, move it to `Paseo.previous.app`, `ditto` the new one in, open it.
export const FORK_SWAP_SCRIPT = `#!/bin/bash
set -u
window_pid=$1 new_app=$2 bundle=$3 sha=$4 build_id=$5 dir=$6
launch_timeout=\${PASEO_FORK_LAUNCH_TIMEOUT:-120}
previous="\${bundle%.app}.previous.app"
launched="$dir/launched.json"
failed="$dir/update-failed.json"

say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

# The window reads this on its next check. rolledBack true: the build did not start, and the
# window does not offer it again. false: nothing was replaced; Restart may try again.
mark_failed() {
  local message=\${2//\\\\/\\\\\\\\}
  message=\${message//\\"/\\\\\\"}
  printf '{"id":"%s","sha":"%s","rolledBack":%s,"message":"%s"}\\n' \\
    "$build_id" "$sha" "$1" "$message" >"$failed.tmp" && mv "$failed.tmp" "$failed"
  say "$2"
}

# Pids running from the bundle. "noworker" leaves out terminal workers: an older daemon's workers
# keep running from the moved bundle, as with fork-update.sh.
bundle_pids() {
  ps -axo pid=,command= | awk -v prefix="$bundle/" -v skip="$1" '{
    pid = $1; cmd = $0; sub(/^ *[0-9]+ /, "", cmd)
    if (index(cmd, prefix) != 1) next
    if (skip == "noworker" && cmd ~ /--paseo-terminal-worker/) next
    print pid
  }'
}

say "Waiting for the window (pid $window_pid) to quit."
for _ in $(seq 1 120); do
  kill -0 "$window_pid" 2>/dev/null || break
  sleep 0.5
done
if kill -0 "$window_pid" 2>/dev/null; then
  mark_failed false "The window did not quit within 60 seconds; nothing was replaced."
  exit 1
fi

blocking="$(bundle_pids noworker)"
if [[ -n $blocking ]]; then
  mark_failed false "Not replacing $bundle; processes $(echo $blocking) still run from it. Quit them, then tap Restart again."
  open "$bundle"
  exit 1
fi

before=" $(echo $(bundle_pids all)) "
rm -rf "$previous"
if ! mv "$bundle" "$previous"; then
  mark_failed false "Could not move $bundle aside; nothing was replaced."
  open "$bundle"
  exit 1
fi
if ! ditto "$new_app" "$bundle"; then
  rm -rf "$bundle"
  mv "$previous" "$bundle"
  mark_failed false "Could not copy the new app into $bundle; your build is back."
  open "$bundle"
  exit 1
fi

rm -f "$launched"
say "Opening build $build_id from $bundle."
open "$bundle"
for _ in $(seq 1 "$launch_timeout"); do
  if [[ -f $launched ]] && grep -q "\\"$sha\\"" "$launched"; then
    say "Build $build_id started. Previous app kept at $previous."
    rm -rf "$(dirname "$new_app")"
    exit 0
  fi
  sleep 1
done

say "Build $build_id did not start within \${launch_timeout}s; going back to the previous app."
new_pids() {
  for pid in $(bundle_pids all); do
    [[ $before == *" $pid "* ]] || echo "$pid"
  done
}
kill -TERM $(new_pids) 2>/dev/null
for _ in $(seq 1 10); do
  [[ -n $(new_pids) ]] || break
  sleep 0.5
done
kill -KILL $(new_pids) 2>/dev/null
rm -rf "$bundle"
mv "$previous" "$bundle"
mark_failed true "Build $build_id did not start within \${launch_timeout}s; went back to the previous build."
open "$bundle"
exit 1
`;
