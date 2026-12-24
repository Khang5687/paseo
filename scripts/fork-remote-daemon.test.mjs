// The host side of fork-remote-daemon.sh, run under bash with a throwaway home and fakes for
// systemctl and the daemon's CLI. `~/pid` stands for the running daemon: 0 is stopped.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "fork-remote-daemon.sh");
const hostProgram = readFileSync(script, "utf8").match(/<<'REMOTE'\n([\s\S]*?)\nREMOTE\n/)[1];

function writeExecutable(file, body) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

/** A host whose daemon runs `old` while a chat works, with the build `waiting` as the next one. */
function setup(t, { waiting = "new" } = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), "fork-remote-daemon-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "paseo-fork");
  for (const name of ["old", "new"]) {
    const cli = path.join(root, "releases", name, "packages/cli");
    writeExecutable(
      path.join(cli, "bin/paseo"),
      `case "$*" in
  "daemon stop"*) echo 0 >"$HOME/pid" ;;
  "daemon status"*) echo '{"localDaemon":"running","daemonVersion":"1.0.0"}' ;;
  "ls "*) echo '[{"shortId":"a1","name":"Builder","status":"running"}]' ;;
esac`,
    );
    writeFileSync(path.join(cli, "package.json"), '{"version":"1.0.0"}');
  }
  symlinkSync(path.join(root, "releases/old"), path.join(root, "current"));
  symlinkSync(path.join(root, "releases", waiting), path.join(root, "next"));
  const units = path.join(home, ".config/systemd/user/paseo.service.d");
  mkdirSync(units, { recursive: true });
  writeFileSync(path.join(units, "fork.conf"), "");
  writeFileSync(path.join(home, "pid"), "100");
  writeExecutable(
    path.join(home, "bin/systemctl"),
    `pid="$(cat "$HOME/pid")"
case "$*" in
  *MainPID*) echo "$pid" ;;
  *ActiveState*)
    if [[ -e $HOME/crashes && $(readlink "$HOME/paseo-fork/current") == */new ]]; then
      printf 'activating\\nauto-restart\\n'
    elif [[ $pid == 0 ]]; then echo inactive; else echo active; fi ;;
  "--user stop"*) echo 0 >"$HOME/pid" ;;
  "--user start"*) if [[ $pid == 0 ]]; then echo >>"$HOME/starts"; echo "$(($(wc -l <"$HOME/starts") + 1))00" >"$HOME/pid"; fi ;;
esac`,
  );
  const program = path.join(home, "host.sh");
  writeFileSync(program, hostProgram);
  const options = {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: home,
      PATH: `${path.join(home, "bin")}:${process.env.PATH}`,
      FORK_DAEMON_POLL_SECONDS: "0.2",
      FORK_DAEMON_SERVING_SECONDS: "2",
    },
  };
  return {
    home,
    root,
    options,
    current: () => path.basename(readlinkSync(path.join(root, "current"))),
    next: () => path.basename(readlinkSync(path.join(root, "next"))),
    daemonPid: () => readFileSync(path.join(home, "pid"), "utf8").trim(),
    run: (action, now = "", sha = "", origin = "") =>
      spawnSync("bash", [program, action, now, sha, origin], options),
    start: (action) => spawn("bash", [program, action, "", "", ""], options),
  };
}

test("the nightly switch goes ahead while a chat works", (t) => {
  const host = setup(t);
  const result = host.run("nightly-check");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(host.current(), "new");
  assert.equal(host.daemonPid(), "200");
  assert.match(result.stdout, /agent a1 Builder is running/);
  assert.equal(existsSync(path.join(host.root, "swap.lock")), false);
});

test("the nightly switch replaces one that waits for a quiet moment", async (t) => {
  const host = setup(t);
  const waiter = host.start("wait-restart");
  const ended = new Promise((resolve) => waiter.on("close", resolve));
  while (!existsSync(path.join(host.root, "swap.lock/pid"))) await sleep(20);
  await sleep(500);
  assert.equal(host.current(), "old");
  const result = host.run("nightly-check");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(host.current(), "new");
  assert.equal(await ended, 143);
});

/** Only `new` keeps chats in the database; its way back notes who ran at that moment. */
function addStorageBack(host) {
  const scripts = path.join(host.root, "releases/new/scripts");
  mkdirSync(scripts, { recursive: true });
  writeFileSync(
    path.join(scripts, "fork-storage-back.mjs"),
    `import { appendFileSync, readFileSync } from "node:fs";
const home = process.env.HOME;
appendFileSync(home + "/back.log", process.argv[2].replace(home, "~") + " pid " + readFileSync(home + "/pid", "utf8"));`,
  );
  return () => {
    const log = path.join(host.root, "../back.log");
    return existsSync(log) ? readFileSync(log, "utf8") : "";
  };
}

test("a new build that does not come up hands the chats back before the old one starts", (t) => {
  const host = setup(t);
  const backLog = addStorageBack(host);
  writeExecutable(
    path.join(host.root, "releases/new/packages/cli/bin/paseo"),
    `case "$*" in
  "daemon stop"*) echo 0 >"$HOME/pid" ;;
  "daemon status"*) if [[ $(readlink "$HOME/paseo-fork/current") == */old ]]; then echo '{"localDaemon":"running","daemonVersion":"1.0.0"}'; else exit 1; fi ;;
esac`,
  );
  const result = host.run("nightly-check");
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /new did not come up; rolling back to old/);
  assert.equal(host.current(), "old");
  assert.equal(host.daemonPid(), "300");
  assert.equal(backLog(), "~/.paseo pid 0\n");
});

test("a new build that crashes is left at once, not when the wait runs out", (t) => {
  const host = setup(t);
  writeFileSync(path.join(host.home, "crashes"), "");
  host.options.env.FORK_DAEMON_SERVING_SECONDS = "600";
  host.options.timeout = 30_000;
  const result = host.run("nightly-check");
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /the daemon ended right after its start/);
  assert.match(result.stdout, /new did not come up; rolling back to old/);
  assert.equal(host.current(), "old");
});

/** A finished build of fork `main` whose `paseo daemon run` is `daemonRun`, and the build action. */
function finishedBuild(t, daemonRun) {
  const host = setup(t, { waiting: "old" });
  const repo = path.join(host.root, "repo");
  const git = (...args) => {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];
    const done = spawnSync("git", ["-C", repo, ...identity, ...args], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  };
  mkdirSync(repo);
  git("init", "--quiet");
  git("commit", "--quiet", "--allow-empty", "-m", "main");
  git("remote", "add", "origin", repo);
  const sha = git("rev-parse", "HEAD");
  const release = path.join(host.root, "releases", sha);
  writeExecutable(
    path.join(release, "packages/cli/bin/paseo"),
    `case "$*" in
  "daemon run") echo "$HOME $PASEO_HOME $PASEO_LISTEN \${PASEO_AGENT_ID:-none}" >"$(dirname "$0")/ran"; ${daemonRun} ;;
  "daemon status --json") echo '{"localDaemon":"running","connectedDaemon":"reachable"}' ;;
esac`,
  );
  writeFileSync(path.join(release, ".fork-built"), "");
  mkdirSync(path.join(release, "packages/server/node_modules/@scope/moved/dist"), {
    recursive: true,
  });
  mkdirSync(path.join(host.root, "bin"));
  copyFileSync(
    path.join(here, "fork-try-daemon.mjs"),
    path.join(host.root, "bin/fork-try-daemon.mjs"),
  );
  host.options.env.PASEO_AGENT_ID = "caller";
  return { host, sha, release, build: () => host.run("build", "", sha, repo) };
}

test("a build becomes the next one after its daemon answered on a home of its own", (t) => {
  const { host, sha, release, build } = finishedBuild(t, "exec sleep 60");
  const result = build();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(host.next(), sha);
  assert.equal(host.daemonPid(), "100");
  const ran = path.join(release, "packages/cli/bin/ran");
  const [home, paseoHome, listen, agent] = readFileSync(ran, "utf8").trimEnd().split(" ");
  assert.equal(home, paseoHome);
  assert.notEqual(home, host.home);
  assert.equal(existsSync(home), false);
  assert.match(listen, /^127\.0\.0\.1:(?!6767$)\d+$/);
  assert.equal(agent, "none");
  assert.equal(existsSync(path.join(release, "packages/server/node_modules")), false);

  rmSync(ran);
  assert.equal(build().status, 0);
  assert.equal(existsSync(ran), false, "a build that started once is not tried again");
});

test("a build whose daemon does not start fails with its error and is not switched to", (t) => {
  const { host, release, build } = finishedBuild(
    t,
    `echo "node:internal/modules:1" >&2; echo "Error [ERR_MODULE_NOT_FOUND]: Cannot find module x" >&2; echo "bye" >&2; exit 1`,
  );
  const result = build();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const last = result.stderr.trim().split("\n").pop();
  assert.match(last, /does not start: Error \[ERR_MODULE_NOT_FOUND\]: Cannot find module x$/);
  assert.equal(host.next(), "old");
  assert.equal(host.daemonPid(), "100");
  assert.equal(existsSync(path.join(release, ".fork-built")), false);
});

test("a rollback hands the chats back, and the way forward leaves them alone", (t) => {
  const host = setup(t);
  const backLog = addStorageBack(host);
  assert.equal(host.run("nightly-check").status, 0);
  assert.equal(host.current(), "new");
  assert.equal(backLog(), "");
  const result = host.run("now-rollback");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(host.current(), "old");
  assert.equal(backLog(), "~/.paseo pid 0\n");
});

test("with no build waiting the nightly switch leaves the daemon alone", (t) => {
  const host = setup(t, { waiting: "old" });
  const result = host.run("nightly-check");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /no build waiting/);
  assert.equal(host.daemonPid(), "100");
});
