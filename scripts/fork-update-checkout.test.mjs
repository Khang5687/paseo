// fork-update.sh's install checkout: an install runs from its own worktree beside the main
// checkout, so a main checkout off main, dirty or locked never blocks it. Runs the real script
// under bash with fakes for the macOS tools it calls before it reaches the build host.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  oneof,
  property,
  record as recordOf,
} from "./property-tests.mjs";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "fork-update.sh");

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function writeExecutable(file, body) {
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

// origin (bare) with two commits on main, a main checkout cloned from it, and fakes on PATH.
function setup() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "fork-update-checkout-")));
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  const main = path.join(root, "git", "paseo");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, seed);
  mkdirSync(path.join(seed, "scripts"));
  copyFileSync(script, path.join(seed, "scripts", "fork-update.sh"));
  writeFileSync(path.join(seed, "notes.txt"), "one\n");
  writeFileSync(path.join(seed, ".gitignore"), "ignored.txt\n");
  git(seed, "add", ".");
  git(seed, "commit", "--quiet", "-m", "first");
  git(seed, "push", "--quiet", "origin", "HEAD:main");
  const first = git(seed, "rev-parse", "HEAD");
  git(root, "clone", "--quiet", origin, main);

  const bin = path.join(root, "bin");
  mkdirSync(bin);
  writeExecutable(bin + "/uname", "[[ $1 == -m ]] && echo arm64 || echo Darwin");
  // A build host with no builds: the run stops in pick_build, after the checkout step.
  writeExecutable(bin + "/ssh", "exit 0");
  const home = path.join(root, "home");
  mkdirSync(home);
  writeFileSync(path.join(home, "build-host"), "buildhost\n");
  mkdirSync(path.join(root, "tmp"));
  return { root, origin, seed, main, first, bin, home };
}

function pushSecondCommit(ctx) {
  writeFileSync(path.join(ctx.seed, "notes.txt"), "two\n");
  git(ctx.seed, "commit", "--quiet", "-am", "second");
  git(ctx.seed, "push", "--quiet", "origin", "HEAD:main");
  return git(ctx.seed, "rev-parse", "HEAD");
}

function installEnv(ctx) {
  return {
    ...gitEnv,
    PATH: `${ctx.bin}:${process.env.PATH}`,
    HOME: ctx.home,
    PASEO_HOME: path.join(ctx.home, ".paseo"),
    TMPDIR: path.join(ctx.root, "tmp"),
    PASEO_FORK_BUILD_HOST_FILE: path.join(ctx.home, "build-host"),
    PASEO_FORK_REMOTES_FILE: path.join(ctx.home, "no-remotes"),
    PASEO_FORK_INSTALL_CHECKOUT: "",
  };
}

/** An install that takes longer than this hangs. */
const HANGS_AFTER_MS = 60_000;

function runInstall(ctx, mode = "--install", env = {}) {
  const updater = path.join(ctx.main, "scripts", "fork-update.sh");
  const result = spawnSync("bash", [updater, mode], {
    // Outside any repository: the script finds its checkout from its own path.
    cwd: ctx.root,
    encoding: "utf8",
    env: { ...installEnv(ctx), ...env },
    timeout: HANGS_AFTER_MS,
    killSignal: "SIGKILL",
  });
  assert.ifError(result.error);
  return result;
}

test("an install runs from its own checkout when the main checkout is dirty, off main and locked", () => {
  const ctx = setup();
  try {
    const install = path.join(ctx.root, "git", "paseo-install");
    // The install checkout an earlier run left: behind origin, dirty, and a stale index.lock.
    git(ctx.main, "worktree", "add", "--quiet", "--detach", install, ctx.first);
    writeFileSync(path.join(install, "notes.txt"), "hand edit\n");
    writeFileSync(path.join(install, "stray.txt"), "x\n");
    const installLock = git(
      install,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index.lock",
    );
    writeFileSync(installLock, "");
    const latest = pushSecondCommit(ctx);

    // The owner's checkout: on another branch, with changes, and its own stale index.lock.
    git(ctx.main, "checkout", "--quiet", "-b", "wip");
    writeFileSync(path.join(ctx.main, "notes.txt"), "owner edit\n");
    writeFileSync(path.join(ctx.main, "untracked.txt"), "keep\n");
    const mainLock = path.join(ctx.main, ".git", "index.lock");
    writeFileSync(mainLock, "");
    const mainHead = git(ctx.main, "rev-parse", "HEAD");

    const result = runInstall(ctx);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Removing a stale .*index\.lock/);
    assert.match(result.stderr, /No Mac app build on buildhost/);
    assert.doesNotMatch(result.stderr, /clean tree/);

    // The install checkout is exactly origin/main.
    assert.equal(git(install, "rev-parse", "HEAD"), latest);
    assert.equal(git(install, "status", "--porcelain", "--ignored"), "");
    assert.equal(existsSync(installLock), false);

    // The main checkout is untouched.
    assert.equal(git(ctx.main, "branch", "--show-current"), "wip");
    assert.equal(git(ctx.main, "rev-parse", "HEAD"), mainHead);
    assert.equal(readFileSync(path.join(ctx.main, "notes.txt"), "utf8"), "owner edit\n");
    assert.equal(existsSync(path.join(ctx.main, "untracked.txt")), true);
    assert.equal(existsSync(mainLock), true);

    // The run that wrote the launchers was the install checkout's own script, and the Restart
    // launcher goes there.
    const launcher = readFileSync(path.join(ctx.home, ".paseo", "fork-daemon", "update"), "utf8");
    assert.match(launcher, new RegExp(`Written by ${install}/scripts/fork-update.sh`));
    assert.match(
      launcher,
      new RegExp(`cd ${install} 2>/dev/null \\|\\| cd ${ctx.main} \\|\\| exit 1`),
    );
    assert.equal(existsSync(path.join(ctx.root, "tmp", "paseo-fork-update.lock")), false);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

// A build host with one build of main. curl (with `curlStatus`) and scp write the tarball and log
// their arguments; the tarball is no archive, so the run stops at tar, after the download's checks.
function runDownload(mode, curlStatus) {
  const ctx = setup();
  try {
    const sha = git(ctx.main, "rev-parse", "HEAD");
    const record = {
      sha,
      dirty: false,
      version: "1.0.0",
      builtAt: "2026-01-01T00:00:00.000Z",
      tarball: "Paseo-mac-arm64.tgz",
      sha256: createHash("sha256").update("app").digest("hex"),
    };
    const recordFile = path.join(ctx.root, "record.json");
    const log = path.join(ctx.root, "downloads.log");
    writeFileSync(recordFile, JSON.stringify(record));
    writeFileSync(log, "");
    writeExecutable(ctx.bin + "/ssh", "echo /builds/build-1/Paseo-mac-arm64.json");
    writeExecutable(
      ctx.bin + "/scp",
      `dest="\${!#}"\nif [[ $dest == *.json ]]; then cp ${recordFile} "$dest"; exit; fi\necho "scp $*" >> ${log}\nprintf app > "$dest"`,
    );
    writeExecutable(
      ctx.bin + "/curl",
      `echo "curl $*" >> ${log}\nwhile [[ $1 != -o ]]; do shift; done\n[[ ${curlStatus} == 0 ]] && printf app > "$2"\nexit ${curlStatus}`,
    );
    const result = runInstall(ctx, mode);
    assert.match(result.stderr, /\[fork-update\] download: \d+s/);
    assert.doesNotMatch(result.stderr, /Download is corrupt/);
    return readFileSync(log, "utf8").trim().split("\n");
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
}

test("the background download leaves the build host's link to the chats", () => {
  const calls = runDownload("--prefetch", 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^curl .*--limit-rate 1M .*\/mac-updates\/Paseo-mac-arm64-build-1\.tgz$/);
});

test("without the file on GitHub the background download is a slow copy from the build host", () => {
  const calls = runDownload("--prefetch", 22);
  assert.equal(calls.length, 2);
  assert.match(calls[1], /^scp -q -l 1200 buildhost:\/builds\/build-1\/Paseo-mac-arm64\.tgz /);
});

test("an install the owner waits for copies from the build host at full speed", () => {
  const calls = runDownload("--install", 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^scp -q buildhost:\/builds\/build-1\/Paseo-mac-arm64\.tgz /);
});

test("the first install creates the install checkout at origin/main", () => {
  const ctx = setup();
  try {
    const latest = pushSecondCommit(ctx);
    const result = runInstall(ctx);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /No Mac app build on buildhost/);
    const install = path.join(ctx.root, "git", "paseo-install");
    assert.equal(git(install, "rev-parse", "HEAD"), latest);
    assert.equal(git(install, "branch", "--show-current"), "");
    // The main checkout was not moved to origin/main.
    assert.equal(git(ctx.main, "rev-parse", "HEAD"), ctx.first);
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

/** Real shells and git take their time, so a property stops here also when asked for more runs. */
const IN_SHELLS = { interruptAfterTimeLimit: 60_000 };

const anyCheckouts = recordOf({
  /** The owner's checkout. */
  branch: constantFrom("main", "wip", "detached"),
  editedByOwner: boolean(),
  newFileOfOwner: boolean(),
  lockedByOwner: boolean(),
  /** What an earlier or cut-off run left in the install checkout. */
  install: constantFrom("missing", "clean", "edited", "locked", "own commit"),
  behind: boolean(),
});

/** A cut-off run left edits and an ignored file in the install checkout. */
const LEFT_OVER = {
  branch: "main",
  editedByOwner: false,
  newFileOfOwner: false,
  lockedByOwner: false,
  install: "edited",
  behind: true,
};

test("rule: an install works from the newest fork main whatever state my checkout is in, and leaves it so", () => {
  assertProperty(
    property(
      anyCheckouts,
      constantFrom("--install", "--prefetch", "--fetch-only"),
      (input, mode) => {
        const ctx = setup();
        const install = path.join(ctx.root, "git", "paseo-install");
        if (input.install !== "missing") {
          git(ctx.main, "worktree", "add", "--quiet", "--detach", install, ctx.first);
        }
        if (input.install === "edited") {
          writeFileSync(path.join(install, "notes.txt"), "cut off\n");
          writeFileSync(path.join(install, "ignored.txt"), "left over\n");
        }
        if (input.install === "own commit") {
          git(install, "commit", "--quiet", "--allow-empty", "-m", "left over");
        }
        if (input.install === "locked") {
          const lock = ["rev-parse", "--path-format=absolute", "--git-path", "index.lock"];
          writeFileSync(git(install, ...lock), "");
        }
        const newest = input.behind ? pushSecondCommit(ctx) : ctx.first;
        if (input.branch === "wip") git(ctx.main, "checkout", "--quiet", "-b", "wip");
        if (input.branch === "detached") git(ctx.main, "checkout", "--quiet", "--detach");
        if (input.editedByOwner) writeFileSync(path.join(ctx.main, "notes.txt"), "owner edit\n");
        if (input.newFileOfOwner) writeFileSync(path.join(ctx.main, "new.txt"), "keep\n");
        if (input.lockedByOwner) writeFileSync(path.join(ctx.main, ".git", "index.lock"), "");
        const ownersCheckout = () => ({
          head: git(ctx.main, "rev-parse", "HEAD"),
          branch: git(ctx.main, "branch", "--show-current"),
          changes: git(ctx.main, "--no-optional-locks", "status", "--porcelain"),
          locked: existsSync(path.join(ctx.main, ".git", "index.lock")),
        });
        const before = ownersCheckout();

        const result = runInstall(ctx, mode);

        // The build host has no build yet, which the script finds out after the checkouts.
        assert.match(result.stderr, /No Mac app build on buildhost/);
        assert.equal(git(install, "rev-parse", "HEAD"), newest);
        assert.equal(git(install, "status", "--porcelain", "--ignored"), "");
        assert.deepEqual(ownersCheckout(), before);
        rmSync(ctx.root, { recursive: true, force: true });
      },
    ),
    { ...IN_SHELLS, numRuns: 8, examples: [[LEFT_OVER, "--install"]] },
  );
});

/** Fakes for a build host with these builds, newest first; scp copies out of `root/builds`. */
function putBuilds(ctx, builds) {
  const folder = path.join(ctx.root, "builds");
  const metas = builds.map((build, index) => {
    const id = `build-${100 - index}`;
    mkdirSync(path.join(folder, id), { recursive: true });
    const meta = path.join(folder, id, "Paseo-mac-arm64.json");
    const tarball = "Paseo-mac-arm64.tgz";
    writeFileSync(path.join(folder, id, tarball), build.cutOff ? "ap" : "app");
    const sha256 = createHash("sha256").update("app").digest("hex");
    const { sha, dirty } = build;
    writeFileSync(
      meta,
      JSON.stringify({ sha, dirty, version: `1.0.${100 - index}`, builtAt: "x", tarball, sha256 }),
    );
    return meta;
  });
  writeExecutable(ctx.bin + "/ssh", metas.map((meta) => `echo ${meta}`).join("\n") || "exit 0");
  writeExecutable(ctx.bin + "/scp", 'from="${*: -2:1}"; cp "${from#buildhost:}" "${!#}"');
  return metas;
}

test("rule: the Mac takes the newest whole build of pushed fork main, and no other", () => {
  const ctx = setup();
  const onMain = [ctx.first, pushSecondCommit(ctx)];
  const tree = git(ctx.main, "rev-parse", "HEAD^{tree}");
  const notPushed = git(ctx.main, "commit-tree", tree, "-p", ctx.first, "-m", "not pushed");
  const anyBuild = recordOf({
    sha: constantFrom(...onMain, notPushed, "0".repeat(40)),
    dirty: boolean(),
    cutOff: boolean(),
  });
  try {
    assertProperty(
      property(array(anyBuild, { minLength: 1, maxLength: 4 }), (builds) => {
        const metas = putBuilds(ctx, builds);
        const { stdout, stderr } = runInstall(ctx);
        const picked = builds.findIndex(({ sha, dirty }) => !dirty && onMain.includes(sha));
        const fetched = /^Fetching buildhost:(\S+) /m.exec(stdout)?.[1];
        assert.equal(fetched, metas[picked], stderr);
        if (picked === -1) assert.match(stderr, /No build of pushed fork main on buildhost/);
        assert.equal(/Download is corrupt/.test(stderr), builds[picked]?.cutOff === true);
      }),
      { ...IN_SHELLS, numRuns: 10 },
    );
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

test("rule: two downloads or installs never work at the same time", () => {
  const ctx = setup();
  const lock = path.join(ctx.root, "tmp", "paseo-fork-update.lock");
  const ended = spawnSync("true").pid;
  const modes = ["--install", "--prefetch", "--fetch-only"];
  const other = recordOf({
    state: constantFrom("none", "running", "ended", "just started"),
    mode: constantFrom(...modes, ""),
    /** How often the waiting run looks before the other one is done. */
    looks: integer({ min: 1, max: 5 }),
  });
  const log = path.join(ctx.root, "calls.log");
  writeExecutable(
    ctx.bin + "/ssh",
    `[[ -e ${lock}.other ]] && echo overlap >>${log}; echo ssh >>${log}`,
  );
  writeExecutable(
    ctx.bin + "/sleep",
    `read -r left <${lock}.other
if ((left > 1)); then echo $((left - 1)) >${lock}.other; else rm -r ${lock} ${lock}.other; fi`,
  );
  try {
    assertProperty(
      property(other, constantFrom(...modes), ({ state, mode: otherMode, looks }, mode) => {
        rmSync(lock, { recursive: true, force: true });
        rmSync(`${lock}.other`, { force: true });
        writeFileSync(log, "");
        if (state !== "none") mkdirSync(lock);
        if (state === "running" || state === "ended") {
          writeFileSync(path.join(lock, "pid"), `${state === "running" ? process.pid : ended}\n`);
          writeFileSync(path.join(lock, "mode"), `${otherMode}\n`);
        }
        if (state === "running") writeFileSync(`${lock}.other`, `${looks}\n`);

        const { stderr } = runInstall(ctx, mode);

        // Only an install waits, and only for the download in the background.
        const refused =
          state === "running" && !(mode === "--install" && otherMode === "--prefetch");
        assert.equal(readFileSync(log, "utf8"), refused ? "" : "ssh\n", stderr);
        assert.equal(/is already running/.test(stderr), refused);
        assert.equal(existsSync(lock), refused);
      }),
      { ...IN_SHELLS, numRuns: 20 },
    );
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

/** A Mac app whose `flags` are what codesign prints for it. */
function writeApp(folder, version, flags = "0x0(none)") {
  mkdirSync(path.join(folder, "Contents", "MacOS"), { recursive: true });
  writeFileSync(path.join(folder, "Contents", "version"), version);
  writeFileSync(path.join(folder, "Contents", "flags"), flags);
}

const versionOf = (app) => {
  const file = path.join(app, "Contents", "version");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
};

/** A Mac that installs apps built on it, with the macOS tools the install calls. */
function mac() {
  const ctx = setup();
  rmSync(path.join(ctx.home, "build-host"));
  const app = path.join(ctx.root, "Applications", "Paseo.app");
  const log = path.join(ctx.root, "calls.log");
  mkdirSync(path.dirname(app));
  writeFileSync(log, "");
  writeExecutable(
    ctx.bin + "/codesign",
    `app="\${!#}"; app="\${app%/Contents/MacOS/Paseo}"
flags="$(cat "$app/Contents/flags")"
if [[ $1 == --verify ]]; then [[ $flags != broken ]]; else echo "CodeDirectory v=20500 flags=$flags" >&2; fi`,
  );
  writeExecutable(ctx.bin + "/ditto", 'cp -R "$1" "$2"');
  writeExecutable(ctx.bin + "/defaults", 'cat "$(dirname "$2")/version"');
  writeExecutable(ctx.bin + "/open", `echo open >>${log}`);
  writeExecutable(ctx.bin + "/sleep", "exec /usr/bin/sleep 0.05");
  // macOS's pgrep leaves out the processes it was started from.
  writeExecutable(
    ctx.bin + "/pgrep",
    `above=" "; pid=$$
while ((pid > 1)); do above+="$pid "; pid="$(($(ps -o ppid= -p "$pid")))"; done
ps -axo pid=,command= | while read -r pid command; do
  [[ $above == *" $pid "* ]] || ! grep -q -- "\${!#}" <<<"$command" || echo "$pid $command"
done`,
  );
  writeExecutable(
    path.join(ctx.main, "scripts", "fork-daemon.sh"),
    `if [[ $1 == where ]]; then echo release; else echo "$1" >>${log}; fi`,
  );
  const env = {
    PASEO_FORK_INSTALL_PATH: app,
    PASEO_FORK_TASKPOLICY: path.join(ctx.bin, "no-taskpolicy"),
  };
  const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  return { ctx, app, env, calls };
}

test("rule: an app that would not open is never installed, and the one before an install is kept", () => {
  const anyApp = constantFrom(
    "0x0(none)",
    "0x2(adhoc)",
    "0x10000(runtime)",
    "0x10002(adhoc,runtime)",
    "broken",
  );
  assertProperty(
    property(array(anyApp, { minLength: 1, maxLength: 4 }), (builds) => {
      const { ctx, app, env, calls } = mac();
      const opens = [];
      for (const [index, flags] of builds.entries()) {
        const built = path.join(ctx.root, `built-${index}`, "Paseo.app");
        writeApp(built, `1.0.${index}`, flags);
        const result = runInstall(ctx, "--install", { ...env, PASEO_FORK_BUILT_APP: built });
        const good = !flags.includes("runtime") && flags !== "broken";
        if (good) opens.push(`1.0.${index}`);
        assert.equal(result.status === 0, good, result.stderr);
        assert.equal(versionOf(app), opens.at(-1) ?? null);
        assert.equal(versionOf(app.replace(".app", ".previous.app")), opens.at(-2) ?? null);
      }
      // The daemon got the same builds and no other.
      assert.equal(calls().filter((call) => call === "stage").length, opens.length);
      rmSync(ctx.root, { recursive: true, force: true });
    }),
    { ...IN_SHELLS, numRuns: 10 },
  );
});

/** Runs `commands` in a program that lies at `file`, as the app's own processes do. */
function runAs(file, commands, args = [], options = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  if (!existsSync(file)) copyFileSync("/bin/bash", file);
  return spawn(file, ["-c", commands, ...args], {
    stdio: ["pipe", "ignore", "ignore"],
    ...options,
  });
}

const RUN_FOR_EVER = "read -r _";
const isAlive = (child) => child.exitCode === null && child.signalCode === null;

test("rule: Restart puts the new build in the window's place, whoever asks for it", async () => {
  const input = recordOf({
    window: constantFrom("closed", "open", "asks itself", "asks itself"),
    oldTerminals: boolean(),
    /** Something else still runs from the app, for example a daemon. */
    stillUsed: constantFrom(false, false, true),
  });
  await assertProperty(
    asyncProperty(input, async ({ window, oldTerminals, stillUsed }) => {
      const { ctx, app, env, calls } = mac();
      writeApp(app, "old");
      const built = path.join(ctx.root, "built", "Paseo.app");
      writeApp(built, "new");
      const helper = path.join(app, "Contents", "Frameworks", "Helper");
      const worker = runAs(helper, oldTerminals ? RUN_FOR_EVER : "", ["--paseo-terminal-worker"]);
      const daemon = runAs(helper, stillUsed ? RUN_FOR_EVER : "");
      const others = [worker, daemon];
      // Also when an expectation fails: a program left running keeps the whole test file waiting.
      try {
        // The app's update card runs a launcher file, which runs this script.
        const status = path.join(ctx.root, "status");
        const launcher = path.join(ctx.root, "launcher");
        const updater = path.join(ctx.main, "scripts", "fork-update.sh");
        writeExecutable(
          launcher,
          `bash ${updater} --install; echo $? >${status}.part; mv ${status}.part ${status}`,
        );
        const options = {
          cwd: ctx.root,
          env: { ...installEnv(ctx), ...env, PASEO_FORK_BUILT_APP: built },
        };
        const windowFile = path.join(app, "Contents", "MacOS", "Paseo");
        if (window === "open") others.push(runAs(windowFile, RUN_FOR_EVER));
        others.push(
          window === "asks itself"
            ? runAs(windowFile, `${launcher} & wait`, [], options)
            : spawn(launcher, { stdio: "ignore", ...options }),
        );
        const startedAt = Date.now();
        while (!existsSync(status)) {
          assert.ok(Date.now() - startedAt < HANGS_AFTER_MS, "the install hangs");
          await sleep(20);
        }

        const installed = readFileSync(status, "utf8") === "0\n";
        assert.equal(installed, !stillUsed);
        assert.equal(versionOf(app), installed ? "new" : "old");
        assert.equal(calls().includes("open"), installed && window !== "closed");
        assert.equal(isAlive(worker), oldTerminals, "terminals of the old app keep running");
      } finally {
        for (const child of others) child.kill("SIGKILL");
        rmSync(ctx.root, { recursive: true, force: true });
      }
    }),
    { ...IN_SHELLS, numRuns: 16 },
  );
});

const realScripts = (folder) =>
  JSON.parse(readFileSync(path.join(path.dirname(script), "..", folder, "package.json"), "utf8"))
    .scripts;

test("rule: the app build takes the steps package.json has today, and stops when they change", () => {
  const ctx = mac().ctx;
  const log = path.join(ctx.root, "steps.log");
  for (const tool of ["npm", "npx", "heavy"]) {
    writeExecutable(
      path.join(ctx.bin, tool),
      tool === "heavy" ? 'exec "$@"' : `echo "${tool} $*" >>${log}`,
    );
  }
  for (const name of ["fork-prepare", "fork-mac-app", "precompress-assets", "fork-metro-cache"]) {
    writeFileSync(
      path.join(ctx.main, "scripts", `${name}.mjs`),
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, "${name}\\n");
if ("${name}" === "fork-metro-cache") console.log("/tmp");`,
    );
  }
  for (const folder of ["app", "desktop"]) {
    mkdirSync(path.join(ctx.main, "packages", folder), { recursive: true });
  }
  const steps = {
    Linux: ["fork-prepare", "fork-mac-app"],
    Darwin: [
      "fork-prepare",
      "fork-metro-cache",
      "npx expo export --platform web",
      "precompress-assets",
      "npm run build:main --workspace=@getpaseo/desktop",
      "npx electron-builder",
    ],
  };
  const position = integer({ min: 0, max: 9 });
  // How a sync with upstream can change what builds the app, or only what lies beside it.
  const change = oneof(
    constantFrom({ kind: "none" }, { kind: "other script" }),
    recordOf({
      kind: constantFrom("drop", "repeat", "add", "swap"),
      folder: constantFrom("", "packages/desktop"),
      position,
    }),
  );
  try {
    assertProperty(
      property(
        constantFrom("Linux", "Darwin"),
        change,
        (system, { kind, folder, position: at }) => {
          writeFileSync(log, "");
          writeExecutable(ctx.bin + "/uname", `[[ $1 == -m ]] && echo arm64 || echo ${system}`);
          let changed = false;
          for (const [where, name] of [
            ["", "build:desktop"],
            ["packages/desktop", "build:package"],
          ]) {
            const scripts = { ...realScripts(where) };
            const chain = scripts[name].split(" && ");
            const index = at % chain.length;
            if (kind === "other script") scripts.start = "echo new";
            if (folder === where) {
              if (kind === "drop") chain.splice(index, 1);
              if (kind === "repeat") chain.splice(index, 0, chain[index]);
              if (kind === "add") chain.splice(index, 0, "node scripts/new-step.mjs");
              if (kind === "swap") chain.push(chain.splice(index, 1)[0]);
            }
            changed ||= chain.join(" && ") !== scripts[name];
            scripts[name] = chain.join(" && ");
            writeFileSync(path.join(ctx.main, where, "package.json"), JSON.stringify({ scripts }));
          }

          const result = runInstall(ctx, "--build-only");

          const ran = readFileSync(log, "utf8").split("\n").filter(Boolean);
          assert.equal(
            /build:desktop changed upstream/.test(result.stderr),
            changed,
            result.stderr,
          );
          assert.deepEqual(
            ran.map((step, index) =>
              step.startsWith(steps[system][index]) ? steps[system][index] : step,
            ),
            changed ? [] : steps[system],
          );
        },
      ),
      { ...IN_SHELLS, numRuns: 25 },
    );
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
});
