#!/usr/bin/env bash
# Fork-only (Khang5687/paseo); never upstreamed.
# A walled second account on the Omen runs the builds the owner hands over (hand_over in
# fork-remote-daemon.sh). A user timer of that account runs this every 10 minutes, as
# /opt/agent-host/paseo/current/scripts/fork-guest-switch.sh, and it moves the account's daemon to
# that build once nothing there works. It takes nothing of the owner's but the files: no password,
# no SSH, no way back. One try per build, so a build whose daemon fails is not restarted again and
# again. A daemon that did not come up and still is silent is not asked before the next build: it
# cannot answer and nothing works there. The account's paseo.service must start the daemon through
# /opt/agent-host/paseo/current.
set -euo pipefail

host="${FORK_GUEST_HOST:-/opt/agent-host}"
health=http://127.0.0.1:24767/api/health
serving_seconds="${FORK_DAEMON_SERVING_SECONDS:-180}"
confirm_seconds="${FORK_DAEMON_CONFIRM_SECONDS:-5}"
state="${XDG_STATE_HOME:-$HOME/.local/state}/paseo-guest-switch"

release="$(readlink -e "$host/paseo/current")"
build="${release##*/}"
moved="$(stat -c %Y "$host/paseo/current")"

daemon_pid() { systemctl --user show -p MainPID --value paseo.service; }

# Whether the daemon runs and started after `current` moved: Node resolves that link at the start,
# so it runs this build.
runs_the_build() {
  local started
  [[ $(daemon_pid) != 0 ]] || return 1
  started="$(systemctl --user show -p ExecMainStartTimestamp --value --timestamp=unix paseo.service)"
  [[ $started == @* ]] && ((${started#@} > moved))
}

# Asks the daemon over its owner socket; busy and no answer both count as not idle.
idle() {
  timeout 120 "$host/bin/node" "$release/scripts/fork-daemon-idle.mjs" \
    --modules "$release" --home "$HOME/.paseo"
}

healthy() { curl -fsS -m 2 -o /dev/null "$health" 2>/dev/null; }

# A build that came up late: it serves, so it is asked again from now on. Before everything that
# leaves, or one slow answer on a later day would restart it under working chats.
if [[ -f $state/failed ]] && healthy; then rm "$state/failed"; fi
runs_the_build && exit 0
[[ ! -f $state/tried || $(<"$state/tried") != "$build" ]] || exit 0
if [[ ! -f $state/failed ]]; then
  idle || exit 0
  # A queued message leaves the queue a moment before its turn shows as running.
  sleep "$confirm_seconds"
  idle || exit 0
fi

mkdir -p "$state"
echo "$build" >"$state/tried"
echo "restarting paseo.service for build $build"
# A build that could not start has used up the unit's start limit, and systemd would refuse this one.
systemctl --user reset-failed paseo.service 2>/dev/null || true
systemctl --user restart paseo.service || true
deadline=$((SECONDS + serving_seconds))
while ((SECONDS < deadline)); do
  if runs_the_build && healthy; then
    rm -f "$state/failed"
    echo "running build $build"
    exit 0
  fi
  sleep 1
done
: >"$state/failed"
echo "build $build did not come up within ${serving_seconds}s; not trying it again. See: journalctl --user -u paseo.service -n 50" >&2
exit 1
