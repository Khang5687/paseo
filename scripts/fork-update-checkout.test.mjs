// fork-update.sh's install checkout: an install runs from its own worktree beside the main
// checkout, so a main checkout off main, dirty or locked never blocks it. Runs the real script
// under bash with fakes for the macOS tools it calls before it reaches the build host.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { fileURLToPath } from "node:url";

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

function runInstall(ctx, mode = "--install") {
  return spawnSync("bash", [path.join(ctx.main, "scripts", "fork-update.sh"), mode], {
    // Outside any repository: the script finds its checkout from its own path.
    cwd: ctx.root,
    encoding: "utf8",
    env: {
      ...gitEnv,
      PATH: `${ctx.bin}:${process.env.PATH}`,
      HOME: ctx.home,
      PASEO_HOME: path.join(ctx.home, ".paseo"),
      TMPDIR: path.join(ctx.root, "tmp"),
      PASEO_FORK_BUILD_HOST_FILE: path.join(ctx.home, "build-host"),
      PASEO_FORK_REMOTES_FILE: path.join(ctx.home, "no-remotes"),
      PASEO_FORK_INSTALL_CHECKOUT: "",
    },
  });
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
