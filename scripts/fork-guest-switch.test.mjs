// The second account's side of a build (fork-guest-switch.sh), run as its timer runs it, with fakes
// for systemctl, curl and the Node that asks the daemon. `~/pid` stands for the account's daemon (0
// is stopped), `~/started` for when it started.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "fork-guest-switch.sh");

function writeExecutable(file, body) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

const now = () => Math.floor(Date.now() / 1000);

/**
 * An account whose daemon started before `current` moved to the build `b`. `answers` are what the
 * idle check says, in order: 0 idle (also once they run out), 1 busy, 2 no answer. `restart` is what
 * a restart leads to.
 */
function setup(t, { answers = [], restart = "works" } = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), "fork-guest-switch-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const host = path.join(home, "host");
  const current = path.join(host, "paseo/current");
  const handOver = (build) => {
    mkdirSync(path.join(host, "paseo/releases", build), { recursive: true });
    rmSync(current, { force: true });
    symlinkSync(`releases/${build}`, current);
    lutimesSync(current, now() - 100, now() - 100);
  };
  handOver("b");
  writeFileSync(path.join(home, "pid"), "100");
  // Whether the daemon serves: its health page and its owner socket.
  writeFileSync(path.join(home, "healthy"), "");
  writeFileSync(path.join(home, "started"), String(now() - 500));
  writeFileSync(path.join(home, "answers"), answers.map((answer) => `${answer}\n`).join(""));
  writeExecutable(
    path.join(host, "bin/node"),
    `echo "$*" >>"$HOME/asked"
[[ -e $HOME/healthy ]] || exit 2
answer="$(sed -n "$(wc -l <"$HOME/asked")p" "$HOME/answers")"
exit "\${answer:-0}"`,
  );
  const restarts = {
    works: `echo 200 >"$HOME/pid"; date +%s >"$HOME/started"; touch "$HOME/healthy"`,
    // systemd tries it again and again, which uses up the unit's start limit.
    "ends at its start": `echo 0 >"$HOME/pid"; date +%s >"$HOME/started"; rm -f "$HOME/healthy"; touch "$HOME/start-limit-hit"`,
    "never answers": `echo 200 >"$HOME/pid"; date +%s >"$HOME/started"; rm -f "$HOME/healthy"`,
    "leaves the old daemon": `:`,
  };
  writeExecutable(
    path.join(home, "bin/systemctl"),
    `case "$*" in
  "--user show -p MainPID --value paseo.service") cat "$HOME/pid" ;;
  "--user show -p ExecMainStartTimestamp --value --timestamp=unix paseo.service") echo "@$(<"$HOME/started")" ;;
  "--user reset-failed paseo.service") rm -f "$HOME/start-limit-hit" ;;
  "--user restart paseo.service")
    [[ ! -e $HOME/start-limit-hit ]] || exit 1
    echo >>"$HOME/restarts"; ${restarts[restart]} ;;
  *) exit 1 ;;
esac`,
  );
  writeExecutable(
    path.join(home, "bin/curl"),
    `[[ "\${@: -1}" == http://127.0.0.1:24767/api/health && -e $HOME/healthy ]]`,
  );
  const lines = (name) => {
    const file = path.join(home, name);
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1) : [];
  };
  return {
    home,
    host,
    handOver,
    startedAt: (seconds) => writeFileSync(path.join(home, "started"), String(seconds)),
    serves: (yes) =>
      yes
        ? writeFileSync(path.join(home, "healthy"), "")
        : rmSync(path.join(home, "healthy"), { force: true }),
    asked: () => lines("asked"),
    restarts: () => lines("restarts").length,
    // Started the way the unit starts it: the file itself, not through bash.
    run: () =>
      spawnSync(script, [], {
        encoding: "utf8",
        timeout: 30_000,
        env: {
          HOME: home,
          PATH: `${path.join(home, "bin")}:/usr/bin:/bin`,
          FORK_GUEST_HOST: host,
          FORK_DAEMON_SERVING_SECONDS: "2",
          FORK_DAEMON_CONFIRM_SECONDS: "0",
        },
      }),
  };
}

test("an idle daemon moves to the build handed over, asked twice before", (t) => {
  const account = setup(t);
  const result = account.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(account.restarts(), 1);
  assert.match(result.stdout, /running build b/);
  const release = path.join(account.host, "paseo/releases/b");
  const ask = `${release}/scripts/fork-daemon-idle.mjs --modules ${release} --home ${account.home}/.paseo`;
  assert.deepEqual(account.asked(), [ask, ask]);
});

test("a daemon that already runs the build is left alone, and nobody asks it anything", (t) => {
  const account = setup(t);
  account.startedAt(now());
  const result = account.run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout + result.stderr, "");
  assert.deepEqual(account.asked(), []);
  assert.equal(account.restarts(), 0);
});

test("a busy daemon, or one that does not answer, waits for the next run", (t) => {
  for (const answers of [[1], [2], [0, 1], [0, 2]]) {
    const account = setup(t, { answers });
    const result = account.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(account.restarts(), 0, String(answers));
    // Nothing was tried, so the next run that finds it idle moves it.
    assert.equal(account.run().status, 0);
    assert.equal(account.restarts(), 1, String(answers));
  }
});

test("a build that does not come up is tried once, and the next build again", (t) => {
  for (const restart of ["ends at its start", "never answers", "leaves the old daemon"]) {
    const account = setup(t, { restart });
    const failed = account.run();
    assert.equal(failed.status, 1, restart + failed.stdout + failed.stderr);
    assert.match(
      failed.stderr,
      /^build b did not come up within 2s; not trying it again\./,
      restart,
    );
    assert.equal(account.restarts(), 1, restart);
    // The same broken daemon on a later run, as one that still has not come up.
    account.startedAt(now() - 500);
    const again = account.run();
    assert.equal(again.status, 0, restart + again.stdout + again.stderr);
    assert.equal(account.restarts(), 1, restart);
    account.handOver("c");
    account.run();
    assert.equal(account.restarts(), 2, restart);
  }
});

test("a daemon that is silent for no known reason is left to itself", (t) => {
  const account = setup(t);
  account.serves(false);
  assert.equal(account.run().status, 0);
  assert.equal(account.restarts(), 0);
});

test("a build that came up late is asked like any other from then on", (t) => {
  const account = setup(t, { restart: "never answers" });
  assert.equal(account.run().status, 1);
  account.serves(true);
  assert.equal(account.run().status, 0);
  // The next build arrives while the daemon gives no answer for a moment.
  account.startedAt(now() - 500);
  account.handOver("c");
  account.serves(false);
  assert.equal(account.run().status, 0);
  assert.equal(account.restarts(), 1);
});
