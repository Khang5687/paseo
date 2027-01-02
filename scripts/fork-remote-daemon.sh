#!/usr/bin/env bash
# Fork-only (Khang5687/paseo); never upstreamed.
# Runs fork main's daemon on a Linux SSH host (e.g. Omen) in place of its npm daemon, so agents on
# that host get the fork's daemon features (the daemon-owned message queue) and keep them while
# this Mac sleeps. The host `local` is the machine this runs on, without SSH: the build host
# (Omen) uses it for its own daemon. See "Running the fork" in CLAUDE.md.
#
#   scripts/fork-remote-daemon.sh <ssh-host> build                build origin/main on the host
#   scripts/fork-remote-daemon.sh local build --head              build this checkout's commit, not pushed yet
#   scripts/fork-remote-daemon.sh local build --head <built.tar.zst> [<modules>]
#                                                                 the same out of what GitHub built
#                                                                 (fork-apps.mjs)
#   scripts/fork-remote-daemon.sh <ssh-host> restart [--now]      switch the host daemon to the newest build
#   scripts/fork-remote-daemon.sh <ssh-host> rollback [--now]     switch back to the previous build
#   scripts/fork-remote-daemon.sh <ssh-host> npm [--now]          drop the fork, run the host's npm daemon again
#   scripts/fork-remote-daemon.sh <ssh-host> status               builds, running daemon, waiting switch
#   scripts/fork-remote-daemon.sh <ssh-host> nightly on|off       at 04:00, switch to a waiting build
#
# restart, rollback and npm never interrupt working agents: they return at once and leave a waiter
# on the host that switches the daemon once nothing is working (no agent running or initializing,
# no running provider subagent, no pending permission, no queued message about to send, no
# schedule run in progress), polling every 30s. Its log is ~/paseo-fork/swap.log on the host. A
# newer request replaces a waiting one. --now switches immediately; restart recovery resumes the
# agents it interrupts. Every switch runs detached from the SSH session (--now follows its log),
# so a dropped connection cannot stop it halfway.
#
# A build starts from the newest build on the host with the same lockfile: its node_modules are
# hardlinked, not installed again. On `local` it also takes the built packages of this checkout when
# they match the commit (fork-prepare.mjs decides). --head builds and leaves `next` alone, so
# fork-build can build before the check is green; after the push a plain build finds it done. With
# what GitHub built, nothing is compiled here: the built files are unpacked over a fresh checkout of
# the commit, and node_modules is linked as above or, for a lockfile no build here has, unpacked too
# (or moved in, when <modules> is the folder fork-modules.mjs put together).
#
# A host can have a walled second account that runs the same builds (the Omen, plan 13 of
# homelab-config): /opt/agent-host/paseo/releases, made there once, the owner's and only readable
# for the account. After a restart action whose daemon answers, the running build goes there, hard
# linked, and /opt/agent-host/paseo/current moves to it; the account's own timer then moves its
# daemon (fork-guest-switch.sh). Without that folder nothing happens.
#
# nightly on installs a systemd user timer (paseo-fork-nightly.timer) that, at 04:00 host time,
# switches at once to a waiting build (next differs from current), also while agents work; it
# replaces a switch that waits for a quiet moment. Nothing happens when no build waits or the host
# runs its npm daemon. The switch runs inside the timer's own service, never in paseo.service's
# control group.
#
# Before a build becomes `next`, its daemon starts once on a throwaway home and port
# (fork-try-daemon.mjs). One that does not start fails the build, and `next` stays as it was.
#
# A switch stops the daemon with --keep-terminals and starts the unit again, so terminals survive
# (the drop-in sets KillMode=process: systemd would otherwise kill the terminal worker with the
# rest of the unit's processes). A switch that ends with the daemon stopped, for any reason short
# of SIGKILL, starts the unit on its way out; a restart that finds nothing to switch but the
# daemon stopped starts it too.
#
# Host layout: ~/paseo-fork/repo is a clone of the fork; each build is a detached worktree in
# ~/paseo-fork/releases/<sha> with its own node_modules. ~/paseo-fork/current and
# ~/paseo-fork/previous are symlinks to builds. A systemd drop-in
# (~/.config/systemd/user/paseo.service.d/fork.conf) points the host's existing paseo.service at
# ~/paseo-fork/current, so the owner's unit file stays untouched. Building never touches the
# running daemon: Node resolves the release's real path at start, so moving `current` only takes
# effect on restart. Each build also bundles the browser web app (build:daemon-web-ui), so a host
# with features.webUi.enabled serves the matching UI at its own address (docs/development.md,
# "Bundled daemon web UI"). ~/paseo-fork/bin holds this script's host side, its idle check and its
# start check, copied on every call.
set -euo pipefail

usage() {
  echo "usage: $0 <ssh-host|local> build [--head [<built.tar.zst> [<modules>]]] | status | restart [--now] | rollback [--now] | npm [--now] | nightly on|off" >&2
  exit 2
}

[[ $# -ge 2 ]] || usage
host="$1"
action="$2"
now="${3:-}"
built="${4:-}"
modules="${5:-}"
[[ -z $built || ($action == build && $now == "--head") ]] || usage
case "$action" in
  build) [[ -z $now || ($now == "--head" && $host == "local") ]] || usage ;;
  status) [[ -z $now ]] || usage ;;
  restart | rollback | npm) [[ -z $now || $now == "--now" ]] || usage ;;
  nightly) [[ $now == on || $now == off ]] || usage ;;
  *) usage ;;
esac

# The checkout this script sits in, whatever folder the caller is in (a Run button, another repo).
cd "$(dirname "${BASH_SOURCE[0]}")/.."
sha=""
checkout=""
if [[ $host == "local" ]]; then checkout="$PWD"; fi
if [[ $now == "--head" ]]; then
  sha="$(git rev-parse HEAD)"
elif [[ $action == "build" ]]; then
  git fetch --quiet origin
  sha="$(git rev-parse origin/main)"
fi
origin_url="$(git remote get-url origin)"
case "$origin_url" in
  git@github.com:*) origin_url="https://github.com/${origin_url#git@github.com:}" ;;
esac

# The host side, written to ~/paseo-fork/bin/fork-remote-daemon-host.sh on every call so a waiter
# can outlive this SSH session.
host_program() {
  cat <<'REMOTE'
# Strict mode stays inside this subshell: a login shell runs ~/.bash_logout on exit, and a failing
# command there (Ubuntu's clear_console without a terminal) would otherwise replace the exit code.
(
set -euo pipefail
action="$1" now="$2" sha="$3" origin_url="$4" checkout="${5:-}" built="${6:-}" modules="${7:-}"
root="$HOME/paseo-fork"
unit_dir="$HOME/.config/systemd/user/paseo.service.d"
dropin="$unit_dir/fork.conf"
self="$root/bin/fork-remote-daemon-host.sh"
lock_dir="$root/swap.lock"
poll_seconds="${FORK_DAEMON_POLL_SECONDS:-30}"
confirm_seconds="${FORK_DAEMON_CONFIRM_SECONDS:-5}"
# A first start can move every chat into the database, on a busy host, with nothing cached yet.
serving_seconds="${FORK_DAEMON_SERVING_SECONDS:-180}"

say() { echo "[$(hostname) $(date '+%Y-%m-%d %H:%M:%S')] $*"; }

cli_of() { echo "$1/packages/cli/bin/paseo"; }

running_cli() {
  if [[ -x $root/current/packages/cli/bin/paseo && -f $dropin ]]; then
    echo "$root/current/packages/cli/bin/paseo"
  else
    command -v paseo || true
  fi
}

# What keeps the daemon busy, one line each; exit 0 idle, 1 busy, 2 could not check. Uses the
# idle check of a fork build (it needs that build's client); a host with no fork build falls back
# to the agents the CLI reports as working.
idle_check() {
  local modules=""
  for link in next current; do
    if [[ -f $root/$link/packages/client/dist/node/index.js ]]; then
      modules="$(readlink -f "$root/$link")"
      break
    fi
  done
  if [[ -n $modules ]]; then
    node "$root/bin/fork-daemon-idle.mjs" --modules "$modules" --home "$HOME/.paseo"
    return
  fi
  local busy
  busy="$({ "$(running_cli)" ls -a -g --json 2>/dev/null || echo "[]"; } | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      let agents = [];
      try { agents = JSON.parse(s); } catch {}
      for (const a of agents.filter((a) => ["running", "initializing"].includes(a.status)))
        console.log(`agent ${a.shortId} ${a.name} is ${a.status}`);
    });')"
  [[ -z $busy ]] || { echo "$busy"; return 1; }
}

write_dropin() {
  mkdir -p "$unit_dir"
  cat >"$dropin" <<UNIT
# Written by the Paseo fork's scripts/fork-remote-daemon.sh. Delete this file (or run the
# script's "npm" action) to run the npm-installed daemon again.
[Service]
ExecStart=
ExecStart=/bin/bash -lc "exec %h/paseo-fork/current/packages/cli/bin/paseo daemon run"
Environment=PASEO_HOME=%h/.paseo
# A switch stops the daemon with --keep-terminals; the terminal worker outlives it and the next
# daemon adopts it. With the default (control-group) systemd kills the worker with the unit.
KillMode=process
UNIT
  systemctl --user daemon-reload
}

daemon_pid() { systemctl --user show -p MainPID --value paseo.service; }

# The version of the daemon that answers, "unknown" for one that asks for a password first;
# nothing when none answers.
answering_version() {
  "$(running_cli)" daemon status --json 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{const j=JSON.parse(s);if(j.localDaemon==="running"&&(j.daemonVersion||/^auth_/.test(j.connectedDaemon)))console.log(j.daemonVersion??"unknown")}catch{}})'
}

# The folder the walled second account takes its builds from, and that account. It writes nothing
# there.
guest="${FORK_GUEST_HOST:-/opt/agent-host}"
guest_uid=1010

# Hands the running build to that account. It runs in a subshell and checks every step itself:
# whatever fails here ends only this, never the switch, and the daemon is left alone.
hand_over() (
  releases="$guest/paseo/releases"
  [[ -d $releases ]] || exit 0
  give_up() {
    say "the second account did not get the build: $1"
    exit 1
  }
  release="$(readlink -e "$root/current")" || give_up "there is no build in $root/current"
  build="${release##*/}"
  current="$guest/paseo/current"
  # omen.sh of homelab-config fills the same folder under this lock, and makes `current` the first
  # time, with what only it sets up beside it.
  [[ -L $current ]] || exit 0
  # Whoever can read a lock file can hold it, also the account, so only the owner may. A chmod would
  # leave a holder that has the file open already.
  lock="$guest/.lock"
  [[ ! -e $lock || $(stat -c %a "$lock") == 600 ]] || rm -f "$lock" || give_up "could not replace $lock"
  (umask 077 && : >>"$lock") && exec 9>>"$lock" && flock -w 5 9 || give_up "could not lock $lock"
  old="$(readlink "$current" || true)"
  old="${old##*/}"
  [[ $old != "$build" ]] || exit 0
  # A rollback moves nothing there: its chats may already be in the newer form.
  if [[ -n $old ]] && git -C "$root/repo" merge-base --is-ancestor "$build" "$old" 2>/dev/null; then
    say "the second account keeps $old, which is newer than $build"
    exit 0
  fi
  # Native packages are built for one Node.
  ours="$("/proc/$(daemon_pid)/exe" --version)" || give_up "could not ask the daemon's Node for its version"
  theirs="$("$guest/bin/node" --version 2>/dev/null || true)"
  [[ $ours == "$theirs" ]] ||
    give_up "the daemon here runs Node $ours and $guest/bin/node is ${theirs:-missing}; run: ~/git/homelab-config/tools/security/agent-account/omen.sh update"

  # A daemon there that started before `current` last moved runs a build older than the two kept
  # here, and that must not go from under it. So nothing is deleted then, up to a limit: the account
  # names its processes itself, and one that is never idle would else fill the disk.
  behind=""
  age="$(ps -U "$guest_uid" -o etimes=,args= |
    awk '/Paseo Supervisor/ && $1 + 0 > max { max = $1 + 0 } END { if (max) print max }')"
  if [[ -n $age ]] && (($(date +%s) - age - $(stat -c %Y "$current") <= 1)); then behind=1; fi
  there=("$releases"/*)
  [[ -z $behind || -d $releases/$build ]] || ((${#there[@]} < 4)) ||
    give_up "its daemon still runs an older build and ${#there[@]} builds are kept for it"

  part="$releases/.part"
  rm -rf "$part" || give_up "could not remove the half copy $part"
  copy="$releases/$build"
  if [[ ! -d $copy ]]; then
    # Made in a folder only the owner can enter, so the account reaches nothing before the checks.
    # A refused copy goes again.
    trap 'rm -rf "$part"' EXIT
    mkdir -m 700 "$part" || give_up "could not make $part"
    # The same files under a second name, so no chmod or chown in there, ever: it would change the
    # build this daemon runs. Another disk: a real copy.
    how=-al
    [[ $(stat -c %d "$release") == "$(stat -c %d "$releases")" ]] || how=-a
    cp "$how" "$release" "$part/build" && rm -rf "$part/build/.git" || give_up "could not copy $build"
    copy="$part/build"
  fi
  # The account must not be able to change a file, run one as its owner, or follow a link out. A
  # refused build goes, also one that was in place already: it is not the one `current` names.
  copy="$(readlink -e "$copy")" || give_up "there is no copy of $build"
  refuse() {
    rm -rf "$releases/$build"
    give_up "$1"
  }
  odd="$(find "$copy" \( -type l -lname '/*' -o ! -type l \( -perm /002 -o -type f -perm /6000 -o ! -perm -004 -o -type d ! -perm -005 \) \) -print -quit)" ||
    refuse "could not check $copy"
  [[ -z $odd ]] || refuse "refused, an absolute link or wrong rights: ${odd#"$copy"/}"
  targets="$(find "$copy" -type l -print0 | xargs -0 -r realpath -m --)" ||
    refuse "could not follow the links in $copy"
  while IFS= read -r target; do
    [[ -z $target || $target == "$copy"/* ]] || refuse "refused, a link leads out of the build, to $target"
  done <<<"$targets"
  [[ -d $releases/$build ]] || mv -T "$copy" "$releases/$build" || give_up "could not put $build in place"

  # A new link renamed over the old one, so nobody ever finds it missing.
  ln -sfn "releases/$build" "$current.new" && mv -T "$current.new" "$current" || give_up "could not move $current"
  say "the second account has $build now"
  [[ -z $behind ]] || { say "its daemon still runs an older build, so none is deleted there"; exit 0; }
  for dir in "$releases"/*; do
    case ${dir##*/} in
      "$build" | "$old") ;;
      *) rm -rf "$dir" || say "could not delete $dir" ;;
    esac
  done
)

# Set while the daemon is stopped by a switch and not yet started again, with the main pid it
# stopped; the exit guard reads both.
stopping=0
stopped_pid=0

# Waits until the unit serves again after a start; $1 is the main pid before the switch. Gives up at
# once when the daemon ended: systemd starts it again every few seconds, and it ends the same way.
wait_until_serving() {
  local before="$1" after version state started="" expected="" lost=0
  if [[ -f $dropin ]]; then
    expected="$(node -p 'require(process.argv[1]).version' "$root/current/packages/cli/package.json" 2>/dev/null || true)"
  fi
  for _ in $(seq 1 "$serving_seconds"); do
    sleep 1
    after="$(daemon_pid)"
    state="$(systemctl --user show -p ActiveState -p SubState --value paseo.service)"
    if [[ $state == *inactive* && -z $started && $lost == 0 ]]; then
      # The old daemon was still on its way down, so the start did nothing. Once more.
      lost=1
      systemctl --user start paseo.service || true
      continue
    fi
    if [[ $state == *failed* || $state == *inactive* || $state == *auto-restart* ]] ||
      [[ -n $started && $after != "0" && $after != "$started" ]]; then
      say "the daemon ended right after its start; see: journalctl --user -u paseo.service -n 50"
      return 1
    fi
    [[ $after != "0" && $after != "$before" ]] || continue
    started="$after"
    version="$(answering_version)"
    if [[ -n $version ]]; then
      if [[ -f $dropin ]]; then
        say "daemon running: version $version, pid $after, from $(readlink "$root/current")"
      else
        say "running the npm daemon again: version $version, pid $after"
      fi
      [[ -z $expected || $version == "$expected" ]] || say "warning: expected version $expected"
      return 0
    fi
  done
  say "daemon did not come back within ${serving_seconds}s; see: journalctl --user -u paseo.service -n 50"
  return 1
}

# `daemon stop` returns when the daemon's supervisor exits; the unit's main process (the launcher
# around it) exits a moment later, and only then does systemd mark the unit inactive.
# `systemctl start` on a unit that is still active does nothing and succeeds, so a start sent in
# that moment is lost and the daemon stays down (the Omen on 2026-11-08: the worker exited at .367,
# the start ran in the same second, the unit went inactive at .567 and nothing started it).
# $1 is the main pid that was stopped. Returns 0 once the unit is down or already runs a new main
# pid (systemd restarted it after a failure; "activating" is that restart under way), 1 when the
# old pid is still up after 30 s.
wait_until_stopped() {
  local before="$1" state pid
  for _ in $(seq 1 100); do
    state="$(systemctl --user show -p ActiveState --value paseo.service)"
    [[ $state == active || $state == deactivating || $state == reloading ]] || return 0
    pid="$(daemon_pid)"
    [[ $pid == "0" || $pid == "$before" ]] || return 0
    sleep 0.3
  done
  return 1
}

# With the daemon stopped, on a switch back from build $1 to the one with the CLI $2: one from before
# v0.22.4 cannot open a paseo.db with chats in it, so they go back to the JSON files it reads
# (docs/fork-integrator.md, "Going back past the move into paseo.db"). Returns 1 when they could not.
storage_back() {
  local script="$1/scripts/fork-storage-back.mjs" version
  [[ -f $script && -f $HOME/.paseo/paseo.db ]] || return 0
  [[ ! -f ${2%/packages/cli/bin/paseo}/scripts/fork-storage-back.mjs ]] || return 0
  version="$("$2" --version 2>/dev/null || true)"
  [[ $(printf '%s\n' "$version" 0.22.4 | sort -V | head -n 1) != 0.22.4 ]] || return 0
  node "$script" "$HOME/.paseo"
}

# Whether a daemon runs, answering or not; one that systemd keeps starting does not.
daemon_runs() { [[ "$(systemctl --user show -p ActiveState --value paseo.service)" == active ]]; }

# Whether the CLI $1 belongs to a build that opens a paseo.db with chats in it.
reads_moved_chats() {
  local version
  version="$("$1" --version 2>/dev/null || true)"
  [[ $(printf '%s\n' "$version" 0.22.4 | sort -V | head -n 1) == 0.22.4 ]]
}

# Stops the daemon with main pid $1 (0: it is down already) through the CLI $2, keeping its terminals.
stop_daemon() {
  [[ $1 != "0" ]] || return 0
  stopping=1
  stopped_pid="$1"
  say "stopping daemon pid $1 (terminals stay)"
  if ! "$2" daemon stop --keep-terminals --json >/dev/null 2>&1; then
    say "stop with --keep-terminals failed; stopping the unit (this closes terminals)"
  elif wait_until_stopped "$1"; then
    return 0
  else
    say "paseo.service still up 30s after the stop; stopping the unit (this closes terminals)"
  fi
  # When this fails as well, a start is lost while the unit still goes down.
  systemctl --user stop paseo.service || wait_until_stopped "$1" || true
}

# Starts the unit with what the drop-in (or its absence) points at; $1 is the main pid before.
start_daemon() {
  say "starting paseo.service"
  systemctl --user start paseo.service || true
  # Until the daemon serves, the exit guard still has to start it: this start may have been lost.
  wait_until_serving "$1" || return 1
  stopping=0
}

restart_daemon() {
  local before
  before="$(daemon_pid)"
  stop_daemon "$before" "$1"
  start_daemon "$before"
}

# Switches back from build $1 to the older one with the CLI $2: stops the daemon through the CLI $3,
# hands the chats back, and only then runs the rest of the arguments, which make it the one the unit
# starts. Systemd and the exit guard can start the unit at any moment, and the older build must never
# start on chats that were not handed back. When they cannot be, build $1 stays.
go_back() {
  local from="$1" to="$2" stop_cli="$3" before went_back=1
  shift 3
  before="$(daemon_pid)"
  stop_daemon "$before" "$stop_cli"
  stopping=1
  # Also ends systemd's own restarts of a build that crashes.
  systemctl --user stop paseo.service || systemctl --user stop paseo.service || true
  if storage_back "$from" "$to"; then
    "$@"
  else
    say "could not make ~/.paseo fit $to, so $(basename "$from") stays, also when it does not run; by hand: docs/fork-integrator.md, \"Going back past the move into paseo.db\""
    went_back=0
  fi
  start_daemon "$before" && [[ $went_back == 1 ]]
}

# After a switch back: when the older daemon ended, build $1, which ran until then and reads every
# chat, comes back, with $2 as the previous one. Always returns 1: the switch did not do what it was
# asked.
go_forward_again() {
  ! daemon_runs || return 1
  say "the older daemon does not stay up; going back to $(basename "$1")"
  point_at_previous "$1" "$2"
  write_dropin
  restart_daemon "$(cli_of "$1")" || true
  return 1
}

point_at() {
  link "$1" "$root/current"
  link "$1" "$root/next"
}

point_at_previous() {
  point_at "$1"
  link "$2" "$root/previous"
}

drop_the_fork() {
  rm -f "$dropin"
  systemctl --user daemon-reload
}

# Exit guard of every switch: releases the lock, and starts the unit when the switch ends before the
# daemon serves (a signal, a failing command under set -e, a start that was lost). It waits for the
# stop to land first, longer than the 90 s systemd gives a stop; a start on a unit that already runs
# does nothing.
on_exit() {
  if [[ $stopping == 1 ]]; then
    for _ in 1 2 3 4; do
      if wait_until_stopped "$stopped_pid"; then break; fi
    done
    say "switch ended before the daemon served; starting paseo.service if it is down"
    systemctl --user start paseo.service ||
      say "could not start paseo.service; see: journalctl --user -u paseo.service -n 50"
  fi
  rm -rf "$lock_dir"
}

# Points the symlink $2 at $1, or ends the switch with a line in the log. A switch forward moves its
# links before it stops the daemon, so a failure there leaves the old daemon running; one back
# writes the link to the running build again first, to fail at the same moment.
link() {
  ln -sfn "$1" "$2" || { say "switch failed: could not point $2 at $1; stopping here"; exit 1; }
}

switch() {
  case "$1" in
    nightly)
      # take_lock may have waited for another switch, such as one back to the npm daemon.
      [[ -f $dropin ]] || { say "nightly: the npm daemon runs here now; not switching"; return 0; }
      switch restart
      ;;
    restart)
      [[ -L $root/next ]] || { say "nothing built yet; run the build action first"; exit 1; }
      if [[ "$(readlink "$root/current" 2>/dev/null)" == "$(readlink "$root/next")" && -f $dropin ]]; then
        # Takes the current drop-in (KillMode) without restarting anything.
        write_dropin
        if [[ "$(daemon_pid)" == "0" ]]; then
          say "$(basename "$(readlink "$root/current")") is current but the daemon is stopped; starting it"
          systemctl --user start paseo.service
          wait_until_serving 0 || return 1
          hand_over || true
          return 0
        fi
        say "already running $(basename "$(readlink "$root/current")"); nothing to switch"
        [[ -z $(answering_version) ]] || hand_over || true
        return 0
      fi
      local stop_cli next current
      stop_cli="$(running_cli)"
      next="$(readlink "$root/next")"
      current="$(readlink "$root/current" 2>/dev/null || true)"
      if [[ -f $HOME/.paseo/paseo.db ]] && reads_moved_chats "$stop_cli" && ! reads_moved_chats "$(cli_of "$next")"; then
        say "$(basename "$next") cannot read the chats of the daemon that runs now; build a newer one first"
        return 1
      fi
      link "$next" "$root/current"
      if [[ -n $current && $current != "$next" ]]; then link "$current" "$root/previous"; fi
      write_dropin
      if restart_daemon "$stop_cli"; then
        hand_over || true
        return 0
      fi
      [[ -n $current && $current != "$next" ]] || return 1
      say "$(basename "$next") did not come up; rolling back to $(basename "$current")"
      # A build that runs and is only silent may just be slow: better than an older one that ends.
      local only_silent=0
      if daemon_runs; then only_silent=1; fi
      go_back "$next" "$(cli_of "$current")" "$(cli_of "$next")" point_at "$current" || true
      if [[ $only_silent == 1 ]]; then go_forward_again "$next" "$current"; fi
      return 1
      ;;
    rollback)
      [[ -L $root/previous ]] || { say "no previous build to roll back to"; exit 1; }
      local stop_cli previous current
      stop_cli="$(running_cli)"
      previous="$(readlink "$root/previous")"
      current="$(readlink "$root/current")"
      link "$current" "$root/current"
      write_dropin
      go_back "$current" "$(cli_of "$previous")" "$stop_cli" point_at_previous "$previous" "$current" && return 0
      go_forward_again "$current" "$previous"
      ;;
    npm)
      local stop_cli
      stop_cli="$(running_cli)"
      if [[ -f $dropin ]]; then
        local current previous
        current="$(readlink "$root/current")"
        previous="$(readlink "$root/previous" 2>/dev/null || echo "$current")"
        go_back "$current" "$(command -v paseo || true)" "$stop_cli" drop_the_fork && return 0
        go_forward_again "$current" "$previous"
      else
        restart_daemon "$stop_cli"
      fi
      ;;
  esac
}

lock_holder() {
  local pid
  pid="$(cat "$lock_dir/pid" 2>/dev/null || true)"
  if [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null; then echo "$pid"; fi
}

# One switch at a time. A newer request replaces a waiting one; a switch in progress (it ignores
# TERM while it runs) finishes first.
take_lock() {
  local holder
  for _ in $(seq 1 240); do
    if mkdir "$lock_dir" 2>/dev/null; then
      # This runs in a subshell: $$ would name the outer bash, and killing that leaves this
      # waiter running without the lock.
      echo "${BASHPID:-$$}" >"$lock_dir/pid"
      trap on_exit EXIT
      return 0
    fi
    holder="$(lock_holder)"
    if [[ -z $holder ]]; then rm -rf "$lock_dir"; continue; fi
    kill "$holder" 2>/dev/null || true
    sleep 0.5
  done
  say "could not take the switch lock from pid $(lock_holder)"
  exit 1
}

wait_then_switch() {
  local what="$1" output status last=""
  take_lock
  trap 'exit 143' TERM
  say "waiting until nothing is working, then: $what"
  while :; do
    if [[ "$(systemctl --user show -p MainPID --value paseo.service)" == "0" ]]; then break; fi
    status=0
    output="$(idle_check 2>&1)" || status=$?
    if [[ $status == 0 ]]; then
      # A queued message leaves the queue a moment before its turn shows as running.
      sleep "$confirm_seconds" &
      wait $!
      status=0
      output="$(idle_check 2>&1)" || status=$?
      [[ $status != 0 ]] || break
    fi
    if [[ $output != "$last" ]]; then
      say "still working:"
      echo "$output" | sed 's/^/  /'
      last="$output"
    fi
    sleep "$poll_seconds" &
    wait $!
  done
  trap '' TERM
  switch "$what"
}

# Deletes the empty folders in the node_modules of $1. Node looks for a package in the nearest folder
# of its name and fails there when it is empty, also when the package itself lies further up.
drop_empty_packages() {
  local release="$1" dir
  for dir in "$release/node_modules" "$release"/packages/*/node_modules; do
    [[ ! -d $dir ]] || find "$dir" -type d -empty -delete
  done
}

# Ends the build when the daemon of $1 does not start. The marker keeps a build from being tried
# twice; the running one needs no try. Without .fork-built the next call makes the build anew, and no
# other build takes its packages.
try_start() {
  local release="$1"
  [[ ! -f $release/.fork-started && $release != "$(readlink "$root/current" 2>/dev/null)" ]] ||
    return 0
  # Builds made before 2026-12-25 have some.
  drop_empty_packages "$release"
  say "starting $sha once, on a home and port of its own"
  node "$root/bin/fork-try-daemon.mjs" "$release" || { rm -f "$release/.fork-built"; exit 1; }
  touch "$release/.fork-started"
}

# Hardlinks node_modules into the fresh worktree $1 from the newest build with the same lockfile, if
# there is one. That is safe between builds: npm ci deletes node_modules instead of writing into it,
# and no build step writes there. A checkout's node_modules is never linked, since agents work in it.
# $2 is a file the newest build must have.
link_modules() {
  local release="$1" needed="$2" from dir
  local install=(package-lock.json patches scripts/postinstall-patches.mjs)
  for from in $(ls -1dt "$root"/releases/*/ 2>/dev/null); do
    from="${from%/}"
    [[ $from != "$release" && -f $from/.fork-built && -e $from/$needed ]] || continue
    git -C "$release" diff --quiet "$(basename "$from")" "$sha" -- "${install[@]}" 2>/dev/null || continue
    for dir in "$from/node_modules" "$from"/packages/*/node_modules; do
      [[ -d $dir && -d $(dirname "$release/${dir#"$from/"}") ]] || continue
      cp -al "$dir" "$release/${dir#"$from/"}"
    done
    drop_empty_packages "$release"
    # fork-prepare rewrites this one in place, which would write through the hardlink.
    rm -f "$release/node_modules/.fork-packages-stamp"
    say "node_modules hardlinked from $(basename "$from")"
    break
  done
}

# Fills the fresh worktree $1 so fork-prepare.mjs finds its work done where nothing changed. Its
# stamps hold hashes of what they were built from, so a wrong seed is only a slower build.
seed_build() {
  local release="$1" name
  # A build GitHub made has only the daemon's packages, and no stamp.
  link_modules "$release" node_modules/.fork-install-stamp
  [[ -d $release/node_modules && -f $checkout/node_modules/.fork-packages-stamp ]] || return 0
  # PACKAGES in fork-prepare.mjs.
  for name in {highlight,protocol,client,relay,plugin,server,cli}/dist expo-two-way-audio/build; do
    [[ -d $checkout/packages/$name ]] && cp -a "$checkout/packages/$name" "$release/packages/$name"
  done
  cp "$checkout/node_modules/.fork-packages-stamp" "$release/node_modules/"
}

# Makes the fresh worktree $1 a finished build out of the files GitHub built from the same commit.
unpack_build() {
  local release="$1"
  say "unpacking $sha, built on GitHub"
  local folder
  if [[ -d $modules ]]; then
    for folder in "$modules/node_modules" "$modules"/packages/*/node_modules; do
      [[ -d $folder ]] && mv "$folder" "$release/${folder#"$modules/"}"
    done
  elif [[ -n $modules ]]; then
    tar -xf "$modules" -C "$release"
  else
    link_modules "$release" node_modules
    [[ -d $release/node_modules ]] || { say "no build here has the packages of $sha"; exit 1; }
  fi
  tar -xf "$built" -C "$release"
  # The first program a switch runs from it.
  "$(cli_of "$release")" --version
}

compile_build() {
  local release="$1"
  seed_build "$release"
  say "building $sha (packages and the daemon's web app)"
  (
    cd "$release"
    # The login PATH carries mise's global Node, whose npm can differ from the repo's pin (npm 12
    # refuses the zod-aot tarball dependency). Each release is a fresh mise dir, so trust it and
    # run under its pin. A host without mise builds with the login PATH's npm.
    run=()
    if command -v mise >/dev/null; then
      mise trust --quiet "$release"
      run=(mise exec --)
    fi
    # tsc in build:server runs out of heap under Node 22's default limit (Node 26's is larger).
    export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=6144"
    # The daemon never needs the Electron binary the desktop workspace downloads.
    # ${run[@]+...}: an empty array under set -u is an error in bash before 4.4 (macOS bash 3.2).
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 ${run[@]+"${run[@]}"} node scripts/fork-prepare.mjs
    tmp="$(${run[@]+"${run[@]}"} node scripts/fork-metro-cache.mjs)"
    # One big job at a time on the build host (fork-heavy.mjs); fork-prepare sees to its own turn.
    turn=()
    command -v heavy >/dev/null && turn=(heavy)
    TMPDIR="$tmp" ${turn[@]+"${turn[@]}"} ${run[@]+"${run[@]}"} npm run build:daemon-web-ui -- --deps-built
  ) >"$release.build.log" 2>&1 || { say "build failed; log: $release.build.log"; exit 1; }
}

# "npm" needs an npm daemon to go to. On a host the fork set up, `paseo` can be a link into the
# running build (the Omen's ~/.local/bin/paseo): the unit would start the fork again, without the
# drop-in that keeps its terminals.
if [[ $action == npm || $action == *-npm ]]; then
  paseo="$(command -v paseo || true)"
  if [[ -z $paseo ]]; then
    say "not switching: there is no npm Paseo here; install one first: npm install -g @getpaseo/cli"
    exit 1
  elif [[ "$(readlink -f "$paseo")" == "$(readlink -f "$root")"/* ]]; then
    say "not switching: $paseo is a build of the fork; remove that link and install the npm Paseo first: npm install -g @getpaseo/cli"
    exit 1
  fi
fi

case "$action" in
  build)
    command -v git >/dev/null && command -v node >/dev/null && command -v npm >/dev/null ||
      { say "needs git, node and npm on the login PATH"; exit 1; }
    systemctl --user cat paseo.service >/dev/null 2>&1 ||
      { say "no systemd user unit paseo.service; install Paseo as a user service first"; exit 1; }
    mkdir -p "$root/releases"
    [[ -d $root/repo/.git ]] || git clone --quiet "$origin_url" "$root/repo"
    if [[ $now == "--head" ]]; then
      git -C "$root/repo" fetch --quiet "$checkout" HEAD
    else
      git -C "$root/repo" fetch --quiet origin
    fi
    release="$root/releases/$sha"
    if [[ -f $release/.fork-built ]]; then
      say "$sha already built"
    else
      rm -rf "$release"
      git -C "$root/repo" worktree prune
      git -C "$root/repo" worktree add --quiet --detach "$release" "$sha"
      if [[ -n $built ]]; then unpack_build "$release"; else compile_build "$release"; fi
      touch "$release/.fork-built"
    fi
    try_start "$release"
    if [[ $now == "--head" ]]; then
      say "built $sha; it becomes the next build once it is on fork main"
    else
      ln -sfn "$release" "$root/next"
    fi
    # Keep current, previous, next and this one; every other build only costs disk.
    for dir in "$root"/releases/*/; do
      dir="${dir%/}"
      case "$dir" in
        "$(readlink "$root/current" 2>/dev/null)" | "$(readlink "$root/previous" 2>/dev/null)" | \
          "$(readlink "$root/next" 2>/dev/null)" | "$release") ;;
        *) git -C "$root/repo" worktree remove --force "$dir" 2>/dev/null || rm -rf "$dir"; rm -f "$dir.build.log" ;;
      esac
    done
    [[ $now == "--head" ]] && exit 0
    if [[ "$(readlink "$root/current" 2>/dev/null)" == "$release" && -f $dropin ]]; then
      say "$sha is already the running build"
    else
      say "built $sha; switch to it with the restart action"
    fi
    ;;
  status)
    for link in current previous next; do
      target="$(readlink "$root/$link" 2>/dev/null || true)"
      say "$link: ${target##*/}"
    done
    say "daemon: $("$(running_cli)" daemon status --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{const j=JSON.parse(s);console.log(j.localDaemon+" "+(j.daemonVersion??""))}catch{console.log("unknown")}})')"
    say "waiting switch: $(lock_holder)"
    ;;
  restart | rollback | npm)
    if [[ $now == "--now" ]]; then
      # Runs detached like a waiter, so closing this SSH session cannot stop it halfway; this side
      # follows its lines in the log and returns its exit code.
      touch "$root/swap.log"
      from="$(($(stat -c %s "$root/swap.log") + 1))"
      nohup setsid bash -l "$self" "now-$action" "" "" "" >>"$root/swap.log" 2>&1 </dev/null &
      switcher=$!
      tail -c "+$from" --pid="$switcher" -f "$root/swap.log" || true
      wait "$switcher"
    else
      nohup setsid bash -l "$self" "wait-$action" "" "" "" >>"$root/swap.log" 2>&1 </dev/null &
      say "switches ($action) once nothing on this host is working; log: $root/swap.log"
    fi
    ;;
  now-restart | now-rollback | now-npm)
    take_lock
    trap '' TERM
    switch "${action#now-}"
    ;;
  wait-restart | wait-rollback | wait-npm)
    wait_then_switch "${action#wait-}"
    ;;
  nightly)
    user_units="$HOME/.config/systemd/user"
    if [[ $now == on ]]; then
      mkdir -p "$user_units"
      # Oneshot with no start timeout: the switch runs in this service. 143 is a newer request
      # replacing it before it began (take_lock sends TERM). KillMode=process:
      # a stop of this service must not kill a switch halfway (the switch ignores TERM; a SIGKILL
      # after the stop timeout would skip the exit guard that starts the daemon again).
      cat >"$user_units/paseo-fork-nightly.service" <<'UNIT'
# Written by the Paseo fork's scripts/fork-remote-daemon.sh ("nightly off" removes it).
[Unit]
Description=Paseo fork: switch to a waiting build, also while chats work
[Service]
Type=oneshot
TimeoutStartSec=infinity
SuccessExitStatus=143
KillMode=process
ExecStart=/bin/bash -l %h/paseo-fork/bin/fork-remote-daemon-host.sh nightly-check - - -
StandardOutput=append:%h/paseo-fork/swap.log
StandardError=append:%h/paseo-fork/swap.log
UNIT
      cat >"$user_units/paseo-fork-nightly.timer" <<'UNIT'
# Written by the Paseo fork's scripts/fork-remote-daemon.sh ("nightly off" removes it).
[Unit]
Description=Paseo fork: nightly switch to a waiting build at 04:00
[Timer]
OnCalendar=*-*-* 04:00:00
[Install]
WantedBy=timers.target
UNIT
      systemctl --user daemon-reload
      systemctl --user enable --now paseo-fork-nightly.timer
      say "nightly switch on; next: $(systemctl --user show -p NextElapseUSecRealtime --value paseo-fork-nightly.timer)"
    else
      systemctl --user disable --now paseo-fork-nightly.timer 2>/dev/null || true
      # A waiter from an earlier night keeps waiting after its unit is gone; TERM stops a waiting
      # one, and one in the middle of a switch ignores it and finishes.
      pid="$(lock_holder)"
      if [[ -n $pid ]] && grep -q paseo-fork-nightly.service "/proc/$pid/cgroup" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
        say "stopped the waiting nightly switch (pid $pid)"
      fi
      rm -f "$user_units/paseo-fork-nightly.service" "$user_units/paseo-fork-nightly.timer"
      systemctl --user daemon-reload
      say "nightly switch off"
    fi
    ;;
  nightly-check)
    next="$(readlink "$root/next" 2>/dev/null || true)"
    if [[ ! -f $dropin ]]; then
      say "nightly: the npm daemon runs here; nothing to switch"
    elif [[ -z $next || $next == "$(readlink "$root/current" 2>/dev/null)" ]]; then
      say "nightly: no build waiting"
    else
      # Working chats do not hold this one back (owner, 2026-12-23): some chat always works, so a
      # waiting switch would never come. It replaces that waiter. Restart recovery sends the chats it
      # interrupts "Resume working.".
      say "nightly: $(basename "$next") waits; switching now, working or not:"
      { idle_check 2>&1 || true; } | sed 's/^/  /'
      take_lock
      trap '' TERM
      switch nightly
    fi
    ;;
esac
)
exit $?
REMOTE
}

# on_host <command>: runs a shell command on the host. `local` is the machine this runs on (the
# build host switching its own daemon): the command runs as a transient user service with what an
# SSH login gets, a clean environment from the home directory (so no checkout's PASEO_* or mise
# config leaks in). A service, not a scope: a scope keeps the caller's process limits (an agent
# shell's syscall filter made every switch fail at its first symlink), and its waiter never sits in
# the control group of the paseo.service that may be running the caller. --wait --pipe hands the
# output and exit code back. KillMode=process lets a waiter the command started outlive its main
# process; the unit stays listed (paseo-fork-<action>-*) until the waiter exits. Killing the
# systemd-run client does not stop its service, so a signal to this script (Ctrl-C, a stop of the
# fork build that runs it) kills the unit's processes itself, except for restart, rollback and npm,
# whose call returns once the waiter or --now switcher is detached and must leave it running.
on_host() {
  if [[ $host == "local" ]]; then
    local runtime="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" status=0
    local unit="paseo-fork-$action-$(date +%Y%m%d-%H%M%S)-$RANDOM"
    case "$action" in
      restart | rollback | npm) ;;
      *) trap "systemctl --user kill $unit.service 2>/dev/null; exit 143" INT TERM HUP ;;
    esac
    systemd-run --user --quiet --collect --wait --pipe -p KillMode=process \
      --unit="$unit" --working-directory="$HOME" -- \
      env -i HOME="$HOME" USER="$USER" LOGNAME="${LOGNAME:-$USER}" LANG="${LANG:-C.UTF-8}" \
      XDG_RUNTIME_DIR="$runtime" DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime/bus" \
      PATH=/usr/local/bin:/usr/bin:/bin bash -c "$1" || status=$?
    trap - INT TERM HUP
    return "$status"
  else
    ssh "$host" "$1"
  fi
}

remote_dir='$HOME/paseo-fork/bin'
# Upload the host side and its two checks, each written beside its target and renamed over it so a
# waiting switch keeps the file it started from.
{
  echo "mkdir -p $remote_dir"
  for name in fork-remote-daemon-host.sh fork-daemon-idle.mjs fork-try-daemon.mjs; do
    echo "cat >$remote_dir/.$name.tmp <<'FORK_FILE_END'"
    if [[ $name == fork-remote-daemon-host.sh ]]; then host_program; else cat "scripts/$name"; fi
    echo "FORK_FILE_END"
    echo "mv -f $remote_dir/.$name.tmp $remote_dir/$name"
  done
} | on_host "bash -s" || { echo "could not copy the host side to $host" >&2; exit 1; }

# A login shell puts the host's node (mise, nvm) on PATH, the same way paseo.service starts the
# daemon. ssh joins its arguments into one command line, so each one is quoted (an empty one would
# otherwise vanish). The host has no credentials for the fork; it clones over public HTTPS.
on_host "bash -l $remote_dir/fork-remote-daemon-host.sh $(printf '%q ' "$action" "$now" "$sha" "$origin_url" "$checkout" "$built" "$modules")" </dev/null
