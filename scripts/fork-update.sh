#!/usr/bin/env bash
# Fork-only (Khang5687/paseo); never upstreamed.
# Syncs fork main with upstream (through scripts/fork-sync.mjs, which only moves main when
# every fork check passes), builds the macOS desktop app from it, and installs it to
# /Applications/Paseo.app. Remote daemon hosts (one SSH alias per line in ~/.paseo-fork-remotes)
# get the same main built, and switched over on install (scripts/fork-remote-daemon.sh).
# See "Running the fork" in CLAUDE.md.
#
# With a build host (one SSH alias in ~/.paseo-fork-build-host), the Mac does not build: "build it"
# runs there (scripts/fork-build.mjs), and the default mode and --install fetch the newest Mac app
# that host built from fork main, check its sha256 and signature, run the packaged smoke launch on
# it, and only then install it. On Linux this script only builds that Mac app (--build-only).
#
# Installing never interrupts agents. The daemon runs from its own copy of a build
# (scripts/fork-daemon.sh), so the app window restarts on the new build at once while the
# daemon keeps working; the daemon switches to the new build by itself once nothing is working.
#
#   scripts/fork-update.sh               sync + build + install (build host: fetch + install)
#   scripts/fork-update.sh --no-sync     build the current checkout and install it
#   scripts/fork-update.sh --build-only  build and smoke-launch the Mac app only: no remote builds,
#                                        never installs (scripts/fork-build.mjs runs this). On
#                                        Linux: build the Mac app tarball (scripts/fork-mac-app.mjs)
#   scripts/fork-update.sh --install     install the last build only (build host: install the
#                                        newest build of fork main; the ready copy --prefetch left
#                                        when it is that build, else fetch it and smoke it first)
#   scripts/fork-update.sh --prefetch    fetch, check and smoke the build host's newest build of
#                                        fork main and keep it as the ready copy for --install;
#                                        never changes the owner's checkout. The window runs it in
#                                        the background, on the charger only
#   scripts/fork-update.sh --fetch-only  fetch, check and smoke the build host's newest build;
#                                        never installs and never changes the owner's checkout
#   scripts/fork-update.sh --restart-now switch the Mac daemon to the installed build now, without
#                                        waiting; interrupted agents resume through restart recovery
#
# --install, --prefetch, --fetch-only and the default mode with a build host run from the install
# checkout (~/git/paseo-install, see update_install_checkout below), never the owner's checkout.
#
# The smoke launch runs from the download (fork-smoke/ beside Paseo.app in the tarball, packed by
# scripts/fork-mac-smoke.mjs) with the new app's own Electron as Node, so fetching builds nothing
# on the Mac.
set -euo pipefail

# Overridable so the install path can be exercised against a scratch app and daemon home.
INSTALL_PATH="${PASEO_FORK_INSTALL_PATH:-/Applications/Paseo.app}"
REMOTES_FILE="${PASEO_FORK_REMOTES_FILE:-$HOME/.paseo-fork-remotes}"
BUILD_HOST_FILE="${PASEO_FORK_BUILD_HOST_FILE:-$HOME/.paseo-fork-build-host}"

remote_hosts() {
  [[ -f $REMOTES_FILE ]] || return 0
  grep -vE '^\s*(#|$)' "$REMOTES_FILE"
}

# timed <name> <command...>: runs the command, logs how long it took, keeps its exit status.
timed() {
  local name="$1" start=$SECONDS status=0
  shift
  "$@" || status=$?
  if [[ $status == 0 ]]; then
    echo "[fork-update] $name: $((SECONDS - start))s" >&2
  else
    echo "[fork-update] $name: failed (exit $status) after $((SECONDS - start))s" >&2
  fi
  return "$status"
}

# The checkout this script sits in, whatever folder the caller is in. Run from a pipe
# (`bash <(git show origin/main:scripts/fork-update.sh)`, docs/fork-updates.md) it sits in none:
# then the caller's checkout.
if [[ -f ${BASH_SOURCE[0]:-} ]]; then
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
else
  cd "$(git rev-parse --show-toplevel)"
fi

if [[ "$(uname -s)" == "Linux" && "${1:-}" != "--build-only" ]]; then
  echo "On Linux this script only builds the Mac app (--build-only); install it on the Mac." >&2
  exit 2
fi

# The modes that take the build host's build (--install, --prefetch, --fetch-only, and the default
# mode with a build host) and --restart-now run from the install checkout, a worktree of this repo
# beside the main checkout, detached at origin/main and used by nothing else. The install needs a
# checkout only for its scripts (fork-daemon.sh), so the owner's checkout is never read for them:
# a main checkout left off main, dirty or locked by a cut-off merge blocked every install.
# PASEO_FORK_INSTALL_CHECKOUT overrides the path. Modes that build on the Mac keep this checkout.
common_dir="$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"
main_checkout="$(dirname "$common_dir")"
install_checkout="${PASEO_FORK_INSTALL_CHECKOUT:-$(dirname "$main_checkout")/paseo-install}"

# Creates the install checkout when missing, then forces it to origin/main: nothing else uses it,
# so local changes there are never work. Called with the update lock held, so no other run is in
# it, and an index.lock no process has open is what a run cut off mid-git left behind.
update_install_checkout() {
  git fetch --quiet origin
  if [[ ! -e $install_checkout ]]; then
    git worktree prune
    git worktree add --quiet --detach "$install_checkout" origin/main
  fi
  local own_common
  own_common="$(cd "$install_checkout" && cd "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P || true)"
  if [[ $own_common != "$common_dir" ]]; then
    echo "$install_checkout is not a worktree of $main_checkout; move it away and run again." >&2
    return 1
  fi
  local index_lock
  index_lock="$(git -C "$install_checkout" rev-parse --path-format=absolute --git-path index.lock)"
  if [[ -e $index_lock ]]; then
    if lsof -t "$index_lock" >/dev/null 2>&1; then
      echo "A git process holds $index_lock; let it finish." >&2
      return 1
    fi
    echo "Removing a stale $index_lock." >&2
    rm -f "$index_lock"
  fi
  # Nothing in the install path needs node_modules or a build here (fork-daemon.sh copies only
  # scripts), so untracked and ignored files go too.
  git -C "$install_checkout" checkout --quiet --force --detach origin/main
  git -C "$install_checkout" clean -ffdxq
}

build_host=""
if [[ -f $BUILD_HOST_FILE ]]; then
  build_host="$(grep -vE '^\s*(#|$)' "$BUILD_HOST_FILE" | head -n 1 | tr -d '[:space:]')"
fi

sync=1
build=1
remotes=1
install=1
fetch=0
prefetch=0
case "${1:-}" in
  "") ;;
  --no-sync) sync=0 ;;
  --build-only) sync=0 remotes=0 install=0 ;;
  --install) sync=0 build=0 ;;
  --prefetch) sync=0 build=0 install=0 fetch=1 prefetch=1 ;;
  --fetch-only) sync=0 build=0 install=0 fetch=1 ;;
  --restart-now)
    # The daemon release was staged from the install checkout; switch it with the same script.
    # It is not updated here: an install may be resetting it, and this takes no lock.
    if [[ -x $install_checkout/scripts/fork-daemon.sh ]]; then
      exec "$install_checkout/scripts/fork-daemon.sh" swap --now
    fi
    exec scripts/fork-daemon.sh swap --now
    ;;
  *) echo "usage: $0 [--no-sync | --build-only | --install | --prefetch | --fetch-only | --restart-now]" >&2; exit 2 ;;
esac

# The default mode and --install take the build host's build in place of building here.
if [[ -n $build_host && $install == 1 && "${1:-}" != "--no-sync" ]]; then
  sync=0 build=0 fetch=1
fi
if [[ $fetch == 1 && -z $build_host ]]; then
  echo "No build host: put its SSH alias in $BUILD_HOST_FILE." >&2
  exit 2
fi

# One fetch or install at a time. Two runs share $fetch_dir, and one run's cleanup deleted it under
# the other ("scp: open local .../paseo-fork-fetch/build.json: No such file or directory"), e.g.
# the Restart button and a terminal run at once. mkdir is atomic; macOS has no flock. An install
# that finds the background --prefetch running waits for it, then installs what it fetched.
lock_dir="${TMPDIR:-/tmp}/paseo-fork-update.lock"
remove_fetch=0
if [[ $fetch == 1 || $install == 1 ]]; then
  waiting=0
  until mkdir "$lock_dir" 2>/dev/null; do
    holder="$(cat "$lock_dir/pid" 2>/dev/null || true)"
    holder_mode="$(cat "$lock_dir/mode" 2>/dev/null || true)"
    # This run took the lock before it re-ran itself from the install checkout (exec keeps the pid).
    [[ $holder == "$$" ]] && break
    if [[ -z $holder ]] || ! kill -0 "$holder" 2>/dev/null; then
      rm -rf "$lock_dir"
      continue
    fi
    if [[ $install == 1 && $holder_mode == --prefetch ]]; then
      [[ $waiting == 1 ]] || echo "Waiting for the background download (pid $holder) to finish." >&2
      waiting=1
      sleep 2
      continue
    fi
    echo "Another fork-update.sh ${holder_mode:-(default mode)} is already running (pid $holder). Let it finish." >&2
    exit 1
  done
  echo $$ >"$lock_dir/pid"
  echo "${1:-}" >"$lock_dir/mode"
  trap 'rm -rf "$lock_dir"; if [[ $remove_fetch == 1 ]]; then rm -rf "$fetch_dir"; fi' EXIT
fi

# Moves the install checkout to origin/main, then runs this script again from there, so the newest
# fork-update.sh always does the install, whichever checkout started it. Inside a function: bash
# parses it whole before running it, so the reset cannot change the lines it is still reading.
# PASEO_FORK_UPDATE_REEXEC holds this pid, so a run started by another run updates again.
run_from_install_checkout() {
  update_install_checkout
  cd "$install_checkout"
  PASEO_FORK_UPDATE_REEXEC=$$ exec scripts/fork-update.sh "$@"
}
if [[ $fetch == 1 && ${PASEO_FORK_UPDATE_REEXEC:-} != "$$" ]]; then
  run_from_install_checkout "$@"
fi

# The Paseo window runs $PASEO_HOME/fork-daemon/prefetch in the background when the feed has a
# newer Mac build and the Mac is on the charger, and $PASEO_HOME/fork-daemon/update when the owner
# taps Restart (docs/fork-updates.md). Both run fork-update.sh from the install checkout (the main
# checkout until a fetch made it) with this run's PATH, since an app opened from the Dock has a bare
# one. They are two files, not one taking a flag: an update launcher an older script wrote ignores
# flags and would install.
if [[ "$(uname -s)" == "Darwin" ]]; then
  updater_dir="${PASEO_HOME:-$HOME/.paseo}/fork-daemon"
  mkdir -p "$updater_dir"
  for launcher in update:--install prefetch:--prefetch; do
    name="${launcher%%:*}" flag="${launcher#*:}"
    {
      echo '#!/usr/bin/env bash'
      echo "# Written by $PWD/scripts/fork-update.sh. The Paseo window runs it."
      printf 'export PATH=%q\n' "$PATH"
      printf 'cd %q 2>/dev/null || cd %q || exit 1\n' "$install_checkout" "$main_checkout"
      echo "exec scripts/fork-update.sh $flag"
    } >"$updater_dir/.$name.partial"
    chmod +x "$updater_dir/.$name.partial"
    mv "$updater_dir/.$name.partial" "$updater_dir/$name"
  done
fi

if [[ $sync == 1 ]]; then
  if [[ "$(git branch --show-current)" != "main" ]]; then
    echo "Check out fork main first (git checkout main)." >&2
    exit 1
  fi
  if [[ -n "$(git status --porcelain)" ]]; then
    echo "Working tree has uncommitted changes; commit or stash them first." >&2
    exit 1
  fi
  # Merges in the ../paseo-sync worktree, runs fork-check, and pushes only if it passes.
  timed "fork-sync" node scripts/fork-sync.mjs --apply
  git pull --ff-only origin main
fi

arch="$(uname -m)"
[[ $arch == "x86_64" ]] && arch="x64"
built_app="${PASEO_FORK_BUILT_APP:-packages/desktop/release/mac-${arch}/Paseo.app}"
build_label="$(git rev-parse --short HEAD)"

if [[ $build == 1 ]]; then
  # The steps of `npm run build:desktop`, minus its clean rebuild of every workspace package:
  # fork-prepare rebuilds those only when their sources changed, and an Android build running
  # beside this one reads their dist/ folders. If upstream changes either script, copy the change
  # here.
  root_chain='npm run build:app-deps:clean && npm run build:clean --workspace=@getpaseo/server && npm run build:clean --workspace=@getpaseo/cli && cd packages/app && cross-env PASEO_WEB_PLATFORM=electron npx expo export --platform web && cd ../.. && node scripts/precompress-assets.mjs packages/app/dist && npm run build:package --workspace=@getpaseo/desktop --'
  desktop_chain='npm run build:main && electron-builder --config electron-builder.yml'
  if [[ "$(node -p 'require("./package.json").scripts["build:desktop"]')" != "$root_chain" ||
    "$(node -p 'require("./packages/desktop/package.json").scripts["build:package"]')" != "$desktop_chain" ]]; then
    echo "build:desktop changed upstream; update the copy of its steps in $0." >&2
    exit 1
  fi
  timed "prepare" node scripts/fork-prepare.mjs
  if [[ "$(uname -s)" == "Linux" ]]; then
    # Cross-build for the Mac (arm64): the steps above with the web app and electron-builder side
    # by side, natives swapped, signed with rcodesign (the fork's certificate, docs/fork-updates.md
    # "Mac signing"), packed as a tarball the Mac fetches. The smoke launch runs on the Mac before
    # it installs.
    timed "mac app (linux cross-build)" node scripts/fork-mac-app.mjs
    exit 0
  fi
  metro_tmp="$(node scripts/fork-metro-cache.mjs)"
  (
    cd packages/app
    turn=()
    command -v heavy >/dev/null && turn=(heavy)
    timed "expo export web" env TMPDIR="$metro_tmp" PASEO_WEB_PLATFORM=electron \
      ${turn[@]+"${turn[@]}"} npx expo export --platform web
  )
  timed "precompress web assets" node scripts/precompress-assets.mjs packages/app/dist
  timed "desktop build:main" npm run build:main --workspace=@getpaseo/desktop
  # Signing is ad-hoc: never pick up whatever certificate is in the keychain.
  # Hardened runtime must be off: with ad-hoc signatures every binary has no Team ID,
  # so library validation refuses to load Electron Framework and the app cannot open.
  # --dir writes no app-update.yml, so the built app has no update feed and cannot
  # auto-update back to stock Paseo.
  # PASEO_DESKTOP_SMOKE launches the packaged app (isolated home and port) after
  # signing and fails the build if it does not start, so a broken app is never installed.
  (
    cd packages/desktop
    timed "electron-builder + smoke" env CSC_IDENTITY_AUTO_DISCOVERY=false PASEO_DESKTOP_SMOKE=1 \
      npx electron-builder --config electron-builder.yml \
      --mac --dir "--${arch}" \
      -c.mac.identity=- \
      -c.mac.hardenedRuntime=false \
      -c.mac.notarize=false
  )
fi

if [[ $build == 1 && $remotes == 1 ]]; then
  # Remote daemons build origin/main, which matches this checkout after the sync above.
  for host in $(remote_hosts); do
    timed "remote build $host" scripts/fork-remote-daemon.sh "$host" build ||
      echo "Remote daemon build on $host failed; the Mac build continues." >&2
  done
fi

# What would keep an app from opening: a bad signature, or hardened runtime on a signature with no
# Team ID (ad-hoc, or the fork's own certificate).
check_signature() {
  low codesign --verify --deep --strict "$1"
  if low codesign -dv "$1/Contents/MacOS/Paseo" 2>&1 | grep -q "flags=.*runtime"; then
    echo "$1 is signed with hardened runtime and no Team ID and will not open. Rebuild." >&2
    return 1
  fi
}

json_field() { node -p 'require(process.argv[1])[process.argv[2]]' "$1" "$2"; }

# The build host's newest Mac app: for --install and --prefetch the newest one built from pushed
# fork main without uncommitted changes, for --fetch-only the newest of all. Sets meta (its record
# on the build host), sha and short, and leaves the record in $lock_dir/build.json.
pick_build() {
  local builds candidate dirty
  meta=""
  builds="$(ssh "$build_host" 'ls -1 ~/.paseo-fork-build/*/Paseo-mac-arm64.json 2>/dev/null | sort -r' </dev/null)"
  [[ -n $builds ]] || {
    echo "No Mac app build on $build_host yet; run node scripts/fork-build.mjs there." >&2
    return 1
  }
  git fetch --quiet origin
  for candidate in $builds; do
    scp -q "$build_host:$candidate" "$lock_dir/build.json"
    sha="$(json_field "$lock_dir/build.json" sha)"
    dirty="$(json_field "$lock_dir/build.json" dirty)"
    if [[ $dirty == false ]] && git merge-base --is-ancestor "$sha" origin/main 2>/dev/null; then
      meta="$candidate"
      break
    fi
    if [[ $install == 0 && $prefetch == 0 ]]; then
      echo "Warning: $candidate is not a build of pushed fork main; --fetch-only checks it anyway." >&2
      meta="$candidate"
      break
    fi
    echo "Skipping $candidate: not a build of pushed fork main." >&2
  done
  [[ -n $meta ]] || {
    echo "No build of pushed fork main on $build_host; run node scripts/fork-build.mjs there." >&2
    return 1
  }
  short="${sha:0:9}"
}

# --prefetch runs while the owner works: its download and checks run at macOS background priority
# (efficiency cores, throttled disk). The smoke launch does not: it starts a whole app under a
# 60 s deadline, which throttled disk reads could miss.
taskpolicy="${PASEO_FORK_TASKPOLICY:-/usr/sbin/taskpolicy}"
low() {
  if [[ $prefetch == 1 && -x $taskpolicy ]]; then
    "$taskpolicy" -b "$@"
  else
    "$@"
  fi
}

# The packaged smoke launch on $1, from the fork-smoke/ folder unpacked beside it, run by the app's
# Plugin Helper as Node (the CLI shim runs the same way: no Dock icon).
smoke_app() {
  local app=$1 driver
  driver="$(dirname "$1")/fork-smoke/smoke.cjs"
  if [[ ! -f $driver ]]; then
    echo "This build has no smoke launch ($driver); it was built before builds carried one. Install it with scripts/fork-update.sh --install from a terminal on a newer build." >&2
    return 1
  fi
  timed "packaged smoke" env ELECTRON_RUN_AS_NODE=1 \
    "$app/Contents/Frameworks/Paseo Helper (Plugin).app/Contents/MacOS/Paseo Helper (Plugin)" \
    "$driver" --app "$app"
}

# Downloads the picked build's tarball to $1. --prefetch runs beside the owner's chats, which reach
# the build host over the same link scp uses: a plain scp took nearly all of a slow Tailscale relay
# and chats stopped loading. So it takes the same file from the GitHub release the build publishes
# to (scripts/fork-mac-publish.mjs), and only without that a scp slow enough to leave room. The
# retries cover the minutes between the feed record and the end of the upload.
mac_release_url="https://github.com/Khang5687/paseo/releases/download/mac-updates"
download_tarball() {
  local source tarball
  source="$build_host:${meta%/*}/$(json_field "$fetch_dir/build.json" tarball)"
  if [[ $prefetch == 0 ]]; then
    scp -q "$source" "$1"
    return
  fi
  tarball="Paseo-mac-arm64-$(basename "${meta%/*}").tgz"
  if low curl -fsSL --limit-rate 1M --connect-timeout 20 --speed-limit 1000 --speed-time 60 \
    --retry 10 --retry-delay 30 --retry-all-errors -o "$1" "$mac_release_url/$tarball"; then
    return
  fi
  echo "GitHub has no $tarball; copying it from $build_host at 150 KB/s." >&2
  # scp counts in Kbit/s.
  low scp -q -l 1200 "$source" "$1"
}

# Downloads the picked build into $fetch_dir, checks its sha256 and signature, and runs the
# packaged smoke launch on it. Sets built_app and build_label.
fetch_dir="${TMPDIR:-/tmp}/paseo-fork-fetch"
fetch_build() {
  rm -rf "$fetch_dir"
  mkdir -p "$fetch_dir"
  cp "$lock_dir/build.json" "$fetch_dir/build.json"
  echo "Fetching $build_host:$meta (main $short, version $(json_field "$fetch_dir/build.json" version), built $(json_field "$fetch_dir/build.json" builtAt))."

  timed "download" download_tarball "$fetch_dir/Paseo.tgz"
  local want got
  want="$(json_field "$fetch_dir/build.json" sha256)"
  got="$(low shasum -a 256 "$fetch_dir/Paseo.tgz" | cut -d' ' -f1)"
  if [[ $got != "$want" ]]; then
    echo "Download is corrupt: sha256 $got, the build host wrote $want." >&2
    rm -f "$fetch_dir/Paseo.tgz"
    return 1
  fi
  low tar xzf "$fetch_dir/Paseo.tgz" -C "$fetch_dir"
  rm -f "$fetch_dir/Paseo.tgz"
  built_app="$fetch_dir/Paseo.app"
  build_label="$short"
  check_signature "$built_app"
  smoke_app "$built_app"
}

# The ready copy: a build --prefetch fetched and smoke-tested, kept until --install takes it or a
# newer build replaces it. ready.json is written last, so a half-done fetch is never ready; the
# window reads it to switch its card from "Downloading update…" to Restart.
prefetch_dir="${PASEO_HOME:-$HOME/.paseo}/fork-daemon/prefetched"
ready_matches() {
  [[ -f $prefetch_dir/ready.json && -d $prefetch_dir/Paseo.app ]] &&
    [[ "$(json_field "$prefetch_dir/ready.json" meta)" == "$meta" ]]
}

used_ready=0
if [[ $fetch == 1 ]]; then
  pick_build
  if [[ $prefetch == 1 ]]; then
    if ready_matches; then
      echo "Build $short is already fetched and smoke-tested in $prefetch_dir."
      exit 0
    fi
    # At most one ready copy: a newer build replaces the old one, and a failed fetch leaves none.
    rm -rf "$prefetch_dir"
    fetch_dir="$prefetch_dir"
    remove_fetch=1
    fetch_build
    node -e '
      const [file, meta, sha, builtAt, app] = process.argv.slice(1);
      const id = require("node:path").basename(require("node:path").dirname(meta));
      const ready = { meta, id, sha, builtAt, app };
      require("node:fs").writeFileSync(file, `${JSON.stringify(ready, null, 2)}\n`);
    ' "$prefetch_dir/.ready.partial" "$meta" "$sha" "$(json_field "$fetch_dir/build.json" builtAt)" "$built_app"
    mv "$prefetch_dir/.ready.partial" "$prefetch_dir/ready.json"
    remove_fetch=0
    echo "Fetched and smoke-tested build $short; Restart installs it from $prefetch_dir."
    exit 0
  fi
  if [[ $install == 1 ]] && ready_matches; then
    built_app="$prefetch_dir/Paseo.app"
    build_label="$short"
    used_ready=1
    echo "Installing build $short, fetched and smoke-tested in the background."
  else
    # Keep a fetched app only for --fetch-only; an install copies it in and deletes it, and any
    # ready copy is of an older build.
    if [[ $install == 1 ]]; then
      remove_fetch=1
      rm -rf "$prefetch_dir"
    fi
    fetch_build
  fi
fi

if [[ $install == 0 ]]; then
  if [[ $fetch == 1 ]]; then
    echo "Fetched and smoke-tested $built_app (not installed: --fetch-only)."
  else
    echo "Build ready at $built_app (not installed: --build-only)."
  fi
  exit 0
fi

# Remote daemons switch to the new build by themselves once nothing on that host is working.
if [[ $sync == 1 || $build == 0 ]]; then
  for host in $(remote_hosts); do
    scripts/fork-remote-daemon.sh "$host" restart || echo "Remote daemon on $host not switched (see above)." >&2
  done
fi

if [[ ! -d $built_app ]]; then
  echo "No build at $built_app; run without --install first." >&2
  exit 1
fi

# --install of a local build skips the build-time smoke launch, so re-check what would break opening.
check_signature "$built_app"

# The daemon part: copy the build in as the next daemon release. A running daemon switches to it
# once nothing is working; with none running, it starts now.
scripts/fork-daemon.sh stage "$built_app" "$build_label"
case "$(scripts/fork-daemon.sh where)" in
  none) scripts/fork-daemon.sh swap --now ;;
  release) scripts/fork-daemon.sh swap-when-idle ;;
  bundle)
    # A daemon the app started from its own bundle runs that bundle's code, so the bundle cannot be
    # replaced under it. It moves to its own release once idle; the window follows on a later run.
    scripts/fork-daemon.sh swap-when-idle
    echo "The daemon still runs from inside an app bundle, so $INSTALL_PATH was not replaced yet."
    echo "It moves to its own copy once no agent is working (log: ${PASEO_HOME:-$HOME/.paseo}/fork-daemon/swap.log)."
    echo "Then run $0 --install again to update the window. This happens once."
    exit 0
    ;;
esac

# The window part: quit the app window (the daemon runs elsewhere and keeps running), replace the
# bundle, and open it again. SIGTERM takes the app's normal quit path.
# Not pgrep: macOS pgrep leaves out its own ancestors, and when Restart runs this script the
# window is its ancestor, so the window was never asked to quit and its helpers then blocked.
# Prints "pid command" for each process whose command starts with $1.
procs_from() {
  ps -axo pid=,command= | awk -v prefix="$1" '{
    pid = $1; cmd = $0; sub(/^ *[0-9]+ /, "", cmd)
    if (index(cmd, prefix) == 1) print pid, cmd
  }'
}
window_pids() { procs_from "${INSTALL_PATH}/Contents/MacOS/Paseo" | awk '{ print $1 }'; }
reopen=0
if [[ -n $(window_pids) ]]; then
  reopen=1
  echo "Restarting the Paseo window on the new build; the daemon and its agents keep running."
  kill -TERM $(window_pids)
  for _ in $(seq 1 60); do
    [[ -n $(window_pids) ]] || break
    sleep 1
  done
fi
# Terminal workers started by an older daemon may still run the old bundle's Helper; they keep
# running from the moved bundle. Anything else from the bundle (the window, a daemon) blocks.
blocking="$(procs_from "${INSTALL_PATH}/" | grep -v -- "--paseo-terminal-worker" || true)"
if [[ -n $blocking ]]; then
  echo "Not replacing $INSTALL_PATH; these processes still run from it:" >&2
  echo "$blocking" >&2
  echo "Quit them, then run: $0 --install" >&2
  exit 1
fi

backup_path="${INSTALL_PATH%.app}.previous.app"
rm -rf "$backup_path"
if [[ -d $INSTALL_PATH ]]; then
  mv "$INSTALL_PATH" "$backup_path"
fi
ditto "$built_app" "$INSTALL_PATH"
# The ready copy is in; free its space.
if [[ $used_ready == 1 ]]; then rm -rf "$prefetch_dir"; fi
echo "Installed $(defaults read "$INSTALL_PATH/Contents/Info" CFBundleShortVersionString) at $INSTALL_PATH from $build_label."
if [[ $reopen == 1 ]]; then open "$INSTALL_PATH"; fi
echo "Previous app kept at $backup_path. To roll back the window: quit Paseo, then"
echo "  rm -rf $INSTALL_PATH && mv $backup_path $INSTALL_PATH"
echo "To roll back the daemon: scripts/fork-daemon.sh rollback [--now]"
