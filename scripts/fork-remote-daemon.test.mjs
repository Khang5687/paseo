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
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  oneof,
  property,
  record,
} from "./property-tests.mjs";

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
  // A run cut off by the time limit may still write here.
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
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
      FORK_DAEMON_SERVING_SECONDS: "5",
    },
  };
  return {
    home,
    root,
    options,
    current: () => path.basename(readlinkSync(path.join(root, "current"))),
    next: () => path.basename(readlinkSync(path.join(root, "next"))),
    previous: () => path.basename(readlinkSync(path.join(root, "previous"))),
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
  mkdirSync(path.join(host.home, ".paseo"));
  writeFileSync(path.join(host.home, ".paseo/paseo.db"), "");
  writeFileSync(
    path.join(scripts, "fork-storage-back.mjs"),
    `import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
const home = process.env.HOME;
const pid = readFileSync(home + "/pid", "utf8");
appendFileSync(home + "/back.log", process.argv[2].replace(home, "~") + " pid " + pid);
if (pid.trim() !== "0" || existsSync(home + "/back-fails")) process.exit(1);
rmSync(home + "/moved", { force: true });`,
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

/** Real shells take their time, so a property stops here also when asked for more runs. */
const IN_SHELLS = { interruptAfterTimeLimit: 60_000 };

/** What `paseo daemon status --json` says about a daemon that runs, by how it is. */
const ANSWERS = {
  works: { localDaemon: "running", connectedDaemon: "reachable", daemonVersion: "1.0.0" },
  "never opens its port": { localDaemon: "not_ready" },
  "hangs with its port open": { localDaemon: "running", connectedDaemon: "unreachable" },
  crashes: { localDaemon: "stopped" },
};
const ALL_WORK = { old: "works", new: "works", npm: "works" };
const VERSIONS = { old: "0.22.1", new: "0.22.4", npm: "0.22.1" };

/**
 * A daemon that goes down only some looks after `daemon stop` returned, as systemd sees it: a start
 * before that does nothing. `$HOME/going` counts the looks still to come. A stop of the unit that
 * fails leaves it on its way down.
 *
 * A build from 0.22.4 on moves the chats at its start (`$HOME/moved`), and an older one that starts
 * on moved chats is noted in `$HOME/cannot-read`. A build that `crashes` ends right after each start
 * (`$HOME/ended`), and systemd starts whatever the unit names by then.
 */
function slowToStop(host, { looks, stopFails, unitStopFails, builds, npmVersion }) {
  const how = { ...ALL_WORK, ...builds };
  const versions = { ...VERSIONS, npm: npmVersion ?? VERSIONS.npm };
  writeExecutable(path.join(host.home, "bin/sleep"), "exit 0");
  const goesDown =
    looks > 0 ? `[[ -e $HOME/going ]] || echo ${looks} >"$HOME/going"` : 'echo 0 >"$HOME/pid"';
  const answers = Object.entries(how).map(
    ([name, mode]) => `${name}) echo '${JSON.stringify(ANSWERS[mode])}' ;;`,
  );
  const programs = {
    old: path.join(host.root, "releases/old/packages/cli/bin/paseo"),
    new: path.join(host.root, "releases/new/packages/cli/bin/paseo"),
    // The npm daemon's own program: never the one of the machine this runs on.
    npm: path.join(host.home, "bin/paseo"),
  };
  for (const [name, program] of Object.entries(programs)) {
    writeExecutable(
      program,
      `case "$*" in
  --version) echo ${versions[name]} ;;
  "daemon stop"*) ${stopFails ? "exit 1" : goesDown} ;;
  "daemon status"*) case "$(<"$HOME/runs")" in ${answers.join(" ")} esac ;;
  "ls "*) echo '[]' ;;
esac`,
    );
  }
  const names = (all) => ` ${all.join(" ")} `;
  const crash = names(Object.keys(how).filter((name) => how[name] === "crashes"));
  const move = names(Object.keys(versions).filter((name) => versions[name] !== "0.22.1"));
  writeExecutable(
    path.join(host.home, "bin/systemctl"),
    `read -r pid <"$HOME/pid"
named() { if [[ -e $HOME/.config/systemd/user/paseo.service.d/fork.conf ]]; then basename "$(readlink "$HOME/paseo-fork/current")"; else echo npm; fi; }
ended() { [[ -e $HOME/ended && $pid != 0 ]]; }
start() {
  local last name; name="$(named)"
  read -r last <"$HOME/last"; echo $((last + 100)) | tee "$HOME/last" >"$HOME/pid"
  echo "$name" >"$HOME/runs"
  if [[ "${move}" == *" $name "* ]]; then touch "$HOME/moved"; elif [[ -e $HOME/moved ]]; then echo "$name" >>"$HOME/cannot-read"; fi
  if [[ "${crash}" == *" $name "* ]]; then touch "$HOME/ended"; else rm -f "$HOME/ended"; fi
}
if ended && [[ ! -e $HOME/going && $(named) != "$(<"$HOME/runs")" ]]; then start; read -r pid <"$HOME/pid"; fi
case "$*" in
  *ActiveState*)
    if [[ -e $HOME/going ]]; then
      read -r left <"$HOME/going"
      if ((left > 1)); then echo $((left - 1)) >"$HOME/going"; else rm "$HOME/going"; echo 0 >"$HOME/pid"; fi
      echo deactivating
    elif [[ $pid == 0 ]]; then echo inactive
    elif ended; then printf 'activating\\nauto-restart\\n'
    else echo active; fi ;;
  *MainPID*) echo "$pid" ;;
  "--user stop"*) ${unitStopFails ? '[[ -e $HOME/going ]] || echo 0 >"$HOME/pid"; exit 1' : 'rm -f "$HOME/going"; echo 0 >"$HOME/pid"'} ;;
  "--user start"*) if [[ $pid == 0 ]]; then start; fi ;;
esac`,
  );
  writeFileSync(path.join(host.home, "last"), "100\n");
  writeFileSync(path.join(host.home, "runs"), `${host.current()}\n`);
  if (how.new === "crashes" && host.current() === "new") {
    writeFileSync(path.join(host.home, "ended"), "");
  }
  /** Whether a daemon runs that does not end right after each start, once a stop has landed. */
  return () =>
    !existsSync(path.join(host.home, "going")) &&
    host.daemonPid() !== "0" &&
    !existsSync(path.join(host.home, "ended"));
}

function pointAt(host, name, build) {
  const file = path.join(host.root, name);
  rmSync(file, { force: true });
  symlinkSync(path.join(host.root, "releases", build), file);
}

/** The looks a switch gives the old daemon to go down, before it stops the unit. */
const PATIENCE = 100;

// Every way to switch gets its own runs, and so does the restart that only has to start.
const SWITCHES = [
  { action: "now-restart", somethingToSwitch: true },
  { action: "now-restart", somethingToSwitch: false, running: false },
  { action: "nightly-check", somethingToSwitch: true },
  { action: "now-rollback", somethingToSwitch: true },
  { action: "now-npm", somethingToSwitch: true },
];

/** Half of the builds work, so a switch that must go through is drawn often enough. */
const anyBuild = oneof(constant("works"), constantFrom(...Object.keys(ANSWERS)));

const anyHost = record({
  running: boolean(),
  looks: oneof(
    integer({ min: 0, max: 20 }),
    integer({ min: PATIENCE + 1, max: PATIENCE + 20 }),
    integer({ min: 2 * PATIENCE + 1, max: 2 * PATIENCE + 2 }),
  ),
  stopFails: boolean(),
  unitStopFails: boolean(),
  newBuild: anyBuild,
  olderBuild: anyBuild,
  npmVersion: constantFrom("0.22.1", "0.22.4", "0.22.10"),
  backFails: boolean(),
});

const calmSwitch = {
  action: "now-restart",
  running: true,
  somethingToSwitch: true,
  looks: 0,
  stopFails: false,
  unitStopFails: false,
  newBuild: "works",
  olderBuild: "works",
  npmVersion: "0.22.1",
  backFails: false,
};

/** The build that has to run after a switch, and whether the switch did what it was asked. */
function endOf({ action, newBuild, olderBuild, npmVersion, backFails }) {
  const back = goesBack({ action });
  const older = action === "now-npm" ? "npm" : "old";
  const olderReadsMoved = older === "npm" && npmVersion !== "0.22.1";
  const cannotGoBack = backFails && !olderReadsMoved;
  if (!back && newBuild === "works") return { build: "new", worked: true };
  if (cannotGoBack) return { build: "new", worked: false };
  // The newer build reads every chat, so it takes over from an older one that ends at its start.
  const newerRan = back || newBuild !== "crashes";
  if (newerRan && olderBuild === "crashes") return { build: "new", worked: false };
  return { build: older, worked: back && olderBuild === "works" };
}

const goesBack = ({ action }) => action === "now-rollback" || action === "now-npm";
/** The nightly switch leaves a daemon alone when there is nothing to switch. */
const switches = (input) =>
  goesBack(input) || input.somethingToSwitch || input.action === "nightly-check";
const stopFailed = (input) => (input.stopFails || input.looks > PATIENCE) && input.unitStopFails;

/** The cases that cannot end well: no build is left that can run on these chats. */
function nothingCanRun(input) {
  const { newBuild, olderBuild, running } = input;
  if (!switches(input)) return !running && olderBuild === "crashes";
  if (newBuild !== "crashes") return false;
  // The chats cannot be handed back while a daemon that nothing can stop still has them.
  const chatsStay = input.unitStopFails && (input.stopFails || input.looks > 2 * PATIENCE);
  return chatsStay || olderBuild === "crashes" || endOf(input).build === "new";
}

function hostFor(t, input) {
  const { newBuild, olderBuild } = input;
  const host = setup(t, { waiting: switches(input) ? "new" : "old" });
  addStorageBack(host);
  if (goesBack(input)) {
    pointAt(host, "current", "new");
    pointAt(host, "previous", "old");
    writeFileSync(path.join(host.home, "moved"), "");
  }
  const builds = { new: newBuild, old: olderBuild, npm: olderBuild };
  const runs = slowToStop(host, { ...input, builds });
  if (!input.running) writeFileSync(path.join(host.home, "pid"), "0\n");
  if (input.backFails) writeFileSync(path.join(host.home, "back-fails"), "");
  return { host, runs };
}

function leavesTheDaemonRunning(t, input) {
  const { host, runs } = hostFor(t, input);

  const result = host.run(input.action);

  const output = result.stdout + result.stderr;
  const cannotRead = existsSync(path.join(host.home, "cannot-read"));
  assert.equal(cannotRead, false, `an older build started on chats it cannot read:\n${output}`);
  if (!nothingCanRun(input)) assert.equal(runs(), true, `the daemon is down after:\n${output}`);
  if (switches(input) && !stopFailed(input)) {
    const end = endOf(input);
    const unit = path.join(host.home, ".config/systemd/user/paseo.service.d/fork.conf");
    assert.equal(existsSync(unit) ? host.current() : "npm", end.build, output);
    // Another `next` would make the coming nightly switch again.
    if (end.build !== "npm") assert.equal(host.next(), end.build, output);
    const rolledBack = input.action === "now-rollback" && end.build === "old";
    if (goesBack(input)) assert.equal(host.previous(), rolledBack ? "new" : "old", output);
    if (input.running) assert.notEqual(host.daemonPid(), "100", "the old daemon still runs");
    assert.equal(result.status, end.worked ? 0 : 1, output);
  }
  rmSync(host.home, { recursive: true, force: true });
}

test("rule: after a switch the daemon runs, however slowly it stopped and whatever failed", (t) => {
  for (const one of SWITCHES) {
    const run = property(anyHost, (input) => leavesTheDaemonRunning(t, { ...input, ...one }));
    assertProperty(run, { interruptAfterTimeLimit: 15_000, numRuns: 10 });
  }
});

test("a switch whose stop fails twice still leaves a daemon running", (t) => {
  const slow = { ...calmSwitch, looks: PATIENCE + 5, unitStopFails: true };
  leavesTheDaemonRunning(t, { ...calmSwitch, stopFails: true });
  leavesTheDaemonRunning(t, slow);
  leavesTheDaemonRunning(t, { ...slow, action: "now-rollback" });
  leavesTheDaemonRunning(t, { ...slow, action: "now-npm" });
  // Still going down after both waits: the exit guard starts it once it is down.
  leavesTheDaemonRunning(t, { ...slow, action: "now-npm", looks: 2 * PATIENCE + 2 });
});

test("a new build that crashes and stops slowly still gives way to the old one", (t) => {
  const slow = { ...calmSwitch, looks: PATIENCE + 5, unitStopFails: true, newBuild: "crashes" };
  for (const running of [true, false]) {
    leavesTheDaemonRunning(t, { ...slow, running });
    leavesTheDaemonRunning(t, { ...slow, running, action: "nightly-check" });
  }
});

const NOT_WORKING = Object.keys(ANSWERS).filter((how) => how !== "works");

test("a build whose chats cannot be handed back stays, also when it crashes or never answers", (t) => {
  for (const newBuild of Object.keys(ANSWERS)) {
    const input = { ...calmSwitch, backFails: true, newBuild };
    leavesTheDaemonRunning(t, { ...input, action: "now-rollback" });
    leavesTheDaemonRunning(t, { ...input, action: "now-npm" });
    leavesTheDaemonRunning(t, { ...input, action: "nightly-check" });
  }
});

test("a new build that does not answer gives way to the old one, also when its port is open", (t) => {
  for (const newBuild of NOT_WORKING) {
    leavesTheDaemonRunning(t, { ...calmSwitch, newBuild, action: "nightly-check" });
  }
});

test("a switch stays on a daemon that asks for a password", (t) => {
  for (const connectedDaemon of ["auth_required", "auth_failed"]) {
    const host = setup(t);
    addStorageBack(host);
    const runs = slowToStop(host, { looks: 0 });
    // It serves, but tells its version only to who logs in.
    writeExecutable(
      path.join(host.root, "releases/new/packages/cli/bin/paseo"),
      `[[ "$*" != "daemon status"* ]] || echo '{"localDaemon":"running","connectedDaemon":"${connectedDaemon}"}'`,
    );

    const result = host.run("nightly-check");

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(host.current(), "new");
    assert.equal(runs(), true);
  }
});

test("a switch back to a daemon that crashes ends on the newer build again", (t) => {
  for (const action of ["now-rollback", "now-npm"]) {
    leavesTheDaemonRunning(t, { ...calmSwitch, action, olderBuild: "crashes" });
  }
});

test("two builds that never answer leave the older one running, on chats it can read", (t) => {
  for (const how of ["never opens its port", "hangs with its port open"]) {
    const input = { ...calmSwitch, newBuild: how, olderBuild: how };
    leavesTheDaemonRunning(t, { ...input, action: "nightly-check" });
    leavesTheDaemonRunning(t, { ...input, action: "now-rollback" });
  }
});

test("npm leaves the fork running on a host with no npm Paseo, wherever `paseo` points", (t) => {
  const program = "releases/new/packages/cli/bin/paseo";
  const places = {
    "the running build": (host) => path.join(host.root, "current/packages/cli/bin/paseo"),
    "another build": (host) => path.join(host.root, program),
    "a link to a link": (host) => {
      const link = path.join(host.home, "paseo-link");
      symlinkSync(path.join(host.root, program), link);
      return link;
    },
    nowhere: () => null,
  };
  for (const [name, place] of Object.entries(places)) {
    const host = setup(t);
    pointAt(host, "current", "new");
    slowToStop(host, { looks: 0, stopFails: false, unitStopFails: false });
    const paseo = path.join(host.home, "bin/paseo");
    rmSync(paseo);
    // Without the machine's own Paseo.
    host.options.env.PATH = `${path.join(host.home, "bin")}:/usr/bin:/bin`;
    const target = place(host);
    if (target) symlinkSync(target, paseo);
    for (const action of ["npm", "now-npm"]) {
      const result = host.run(action);
      assert.equal(result.status, 1, name + result.stdout + result.stderr);
      assert.match(result.stdout, /not switching: .*npm install -g @getpaseo\/cli/, name);
    }
    assert.equal(host.daemonPid(), "100", name);
    assert.equal(host.current(), "new", name);
    assert.equal(
      existsSync(path.join(host.home, ".config/systemd/user/paseo.service.d/fork.conf")),
      true,
      name,
    );
  }
});

test("npm hands the chats back only to a Paseo that cannot read them", (t) => {
  for (const [npmVersion, handedBack] of [
    ["0.22.1", true],
    ["0.22.4", false],
    ["0.22.10", false],
    ["0.9.0", true],
  ]) {
    const host = setup(t);
    const backLog = addStorageBack(host);
    pointAt(host, "current", "new");
    slowToStop(host, { looks: 0, stopFails: false, unitStopFails: false, npmVersion });
    const result = host.run("now-npm");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(backLog() !== "", handedBack, npmVersion);
  }
});

test("a restart never starts an older build on chats a newer npm daemon moved", (t) => {
  const host = setup(t);
  addStorageBack(host);
  pointAt(host, "current", "new");
  pointAt(host, "previous", "old");
  writeFileSync(path.join(host.home, "moved"), "");
  const calm = { looks: 0, stopFails: false, unitStopFails: false };
  const runs = slowToStop(host, { ...calm, npmVersion: "0.22.10" });
  assert.equal(host.run("now-rollback").status, 0);
  assert.equal(host.run("now-npm").status, 0);
  const npmDaemon = host.daemonPid();
  const result = host.run("now-restart");
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /old cannot read the chats of the daemon that runs now/);
  assert.equal(runs(), true);
  assert.equal(host.daemonPid(), npmDaemon);
  assert.equal(existsSync(path.join(host.home, "cannot-read")), false);
});

test("the hand-back leaves a home alone whose chats were never moved, whatever build made it", (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "fork-storage-back-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, "paseo.db");
  // No table at all, a build from before the access store (v0.18.2), and one with it (v0.22.0).
  for (const stores of [null, { timeline: 3 }, { timeline: 3, access: 1 }]) {
    rmSync(file, { force: true });
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE kept (text TEXT)");
    if (stores) db.exec("CREATE TABLE schema_versions (module TEXT, version INTEGER)");
    for (const [module, version] of Object.entries(stores ?? {})) {
      db.prepare("INSERT INTO schema_versions VALUES (?, ?)").run(module, version);
    }
    db.close();
    const before = readFileSync(file);
    const args = [path.join(here, "fork-storage-back.mjs"), home];
    const result = spawnSync(process.execPath, args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Nothing to do/);
    assert.deepEqual(readFileSync(file), before);
  }
});

test("a rollback whose stop fails still hands the chats back", (t) => {
  const host = setup(t);
  const backLog = addStorageBack(host);
  pointAt(host, "current", "new");
  pointAt(host, "previous", "old");
  const runs = slowToStop(host, { looks: PATIENCE + 5, stopFails: false, unitStopFails: true });
  const result = host.run("now-rollback");
  assert.equal(runs(), true);
  assert.equal(host.current(), "old");
  assert.match(backLog(), /pid 0/, result.stdout + result.stderr);
});

test("a start sent while the stopped daemon still goes down is not lost", (t) => {
  const host = setup(t);
  const input = { looks: 3, stopFails: false, unitStopFails: false };
  const runs = slowToStop(host, input);
  const result = host.run("now-restart");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(runs(), true);
  assert.equal(host.current(), "new");
});

test("a restart with nothing to switch starts a stopped daemon", (t) => {
  const host = setup(t, { waiting: "old" });
  const runs = slowToStop(host, { looks: 0, stopFails: false, unitStopFails: false });
  writeFileSync(path.join(host.home, "pid"), "0\n");
  assert.equal(host.run("now-restart").status, 0);
  assert.equal(runs(), true);
});

/** A fork whose build steps are fakes: its web app is a file with the commit it was made from. */
function buildHost(t, { mise, heavy }) {
  const host = setup(t);
  const bin = path.join(host.home, "bin");
  symlinkSync(process.execPath, path.join(bin, "node"));
  const inTurn =
    'while [[ $1 == exec || $1 == -- ]]; do shift; done; [[ $1 == trust ]] || exec "$@"';
  if (mise) writeExecutable(path.join(bin, "mise"), inTurn);
  if (heavy) writeExecutable(path.join(bin, "heavy"), inTurn);
  writeExecutable(
    path.join(bin, "npm"),
    "[[ $1 == run && $2 == build:daemon-web-ui ]] && git rev-parse HEAD >web-app",
  );
  // Without the mise and heavy of the machine this runs on.
  host.options.env.PATH = `${bin}:/usr/bin:/bin`;
  const fork = path.join(host.home, "fork");
  const git = (...args) => {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];
    const done = spawnSync("git", ["-C", fork, ...identity, ...args], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  };
  mkdirSync(path.join(fork, "scripts"), { recursive: true });
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(
    path.join(fork, "scripts/fork-prepare.mjs"),
    `import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("node_modules", { recursive: true });
writeFileSync("node_modules/.fork-install-stamp", "");`,
  );
  writeFileSync(path.join(fork, "scripts/fork-metro-cache.mjs"), 'console.log("/tmp");');
  // The daemon of a build is tried once; here it was.
  writeFileSync(path.join(fork, ".fork-started"), "");
  const commit = (lockfile) => {
    writeFileSync(path.join(fork, "package-lock.json"), lockfile);
    git("add", ".");
    git("commit", "--quiet", "--allow-empty", "-m", "change");
    return git("rev-parse", "HEAD");
  };
  return { host, fork, commit };
}

test("rule: every build of this fork carries the web app of its own commit", (t) => {
  assertProperty(
    property(
      record({ mise: boolean(), heavy: boolean() }),
      array(record({ newPackages: boolean(), notPushedYet: boolean() }), {
        minLength: 1,
        maxLength: 3,
      }),
      (tools, builds) => {
        const { host, fork, commit } = buildHost(t, tools);
        for (const [index, { newPackages, notPushedYet }] of builds.entries()) {
          const sha = commit(newPackages ? `packages ${index}` : "packages");
          const args = ["build", notPushedYet ? "--head" : "", sha, fork, fork];
          const program = path.join(host.home, "host.sh");
          const result = spawnSync("bash", [program, ...args], host.options);
          assert.equal(result.status, 0, result.stdout + result.stderr);
          const webApp = path.join(host.root, "releases", sha, "web-app");
          assert.equal(existsSync(webApp) && readFileSync(webApp, "utf8"), `${sha}\n`);
        }
        rmSync(host.home, { recursive: true, force: true });
      },
    ),
    { ...IN_SHELLS, numRuns: 8 },
  );
});

/** `fork-remote-daemon.sh local ...` from a shell with `openFiles` as its limit and Paseo's own env. */
async function switchThisMachine(host, args, openFiles) {
  const bin = path.join(host.home, "bin");
  // A service starts with systemd's limits, a scope with the caller's.
  writeExecutable(
    path.join(bin, "systemd-run"),
    `echo "$*" >>"$HOME/services"
[[ " $* " == *" --scope "* ]] || ulimit -Sn "$(ulimit -Hn)"
while [[ $1 != -- ]]; do shift; done
shift
exec "$@"`,
  );
  // Follows the log until the switch ends, without tail's one second between looks.
  writeExecutable(
    path.join(bin, "tail"),
    `while kill -0 "\${3#--pid=}" 2>/dev/null; do /usr/bin/sleep 0.02; done
/usr/bin/tail "$1" "$2" "$5"`,
  );
  writeFileSync(
    path.join(host.home, ".bash_profile"),
    `export PATH="${bin}:${path.dirname(process.execPath)}:$PATH"\n`,
  );
  for (const name of ["old", "new"]) {
    const cli = path.join(host.root, "releases", name, "packages/cli/bin/paseo");
    const body = readFileSync(cli, "utf8").split("\n").slice(1).join("\n");
    writeExecutable(cli, `echo "$(ulimit -Sn) \${PASEO_AGENT_ID:-none}" >>"$HOME/seen"\n${body}`);
  }
  const child = spawn(
    "bash",
    ["-c", `ulimit -Sn ${openFiles}; exec bash "$@"`, "-", script, "local", ...args],
    { ...host.options, env: { ...host.options.env, PASEO_AGENT_ID: "caller" } },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (output += part));
  const status = await new Promise((resolve) => child.on("close", resolve));
  const seen = readFileSync(path.join(host.home, "seen"), "utf8").trim().split("\n");
  const services = readFileSync(path.join(host.home, "services"), "utf8").trim().split("\n");
  return { status, output, seen: [...new Set(seen)], services };
}

const hardLimit = spawnSync("bash", ["-c", "ulimit -Hn"], { encoding: "utf8" }).stdout.trim();

test("rule: a switch of this machine's own daemon keeps no limit and no setting of its caller", async (t) => {
  await assertProperty(
    asyncProperty(
      constantFrom(["status"], ["restart", "--now"], ["npm", "--now"]),
      integer({ min: 64, max: 900 }),
      boolean(),
      async (args, openFiles, newBuildCrashes) => {
        const host = setup(t);
        const builds = { new: newBuildCrashes ? "crashes" : "works" };
        slowToStop(host, { looks: 0, stopFails: false, unitStopFails: false, builds });
        const { status, output, seen, services } = await switchThisMachine(host, args, openFiles);
        assert.deepEqual(seen, [`${hardLimit} none`], output);
        // Without it the daemon's stop takes the switch that waits for it down too.
        for (const service of services) assert.match(service, / -p KillMode=process /);
        // What it printed and how it ended come back to the caller.
        const failed = newBuildCrashes && args[0] === "restart";
        assert.equal(status, failed ? 1 : 0, output);
        const last = { status: /current: old/, npm: /running the npm daemon again/ };
        assert.match(output, last[args[0]] ?? (failed ? /did not come up/ : /daemon running/));
        rmSync(host.home, { recursive: true, force: true });
      },
    ),
    { ...IN_SHELLS, numRuns: 12 },
  );
});
