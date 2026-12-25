import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { array, assert as assertProperty, constantFrom, property } from "./property-tests.mjs";

const script = path.join(import.meta.dirname, "fork-sync.mjs");

// A fork checkout with origin and upstream remotes, a sync worktree path and its own HOME, so
// fork-sync's state (~/.paseo-fork-sync) stays inside the temp dir.
function forkRepos() {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-sync-"));
  const home = path.join(root, "home");
  mkdirSync(home);
  const env = {
    ...process.env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
  for (const remote of ["origin.git", "upstream.git"]) {
    git(root, "init", "--quiet", "--bare", "-b", "main", remote);
  }
  const seed = path.join(root, "seed");
  git(root, "init", "--quiet", "-b", "main", seed);
  writeFileSync(path.join(seed, "a.txt"), "base\n");
  git(seed, "add", ".");
  git(seed, "commit", "--quiet", "-m", "base");
  git(seed, "push", "--quiet", path.join(root, "origin.git"), "HEAD:main");
  git(seed, "push", "--quiet", path.join(root, "upstream.git"), "HEAD:main");
  let upstreamCommits = 0;
  const upstreamCommit = () => {
    upstreamCommits += 1;
    writeFileSync(path.join(seed, `up${upstreamCommits}.txt`), "upstream\n");
    git(seed, "add", ".");
    git(seed, "commit", "--quiet", "-m", `upstream ${upstreamCommits}`);
    git(seed, "push", "--quiet", path.join(root, "upstream.git"), "HEAD:main");
  };
  upstreamCommit();
  const main = path.join(root, "main");
  git(root, "clone", "--quiet", path.join(root, "origin.git"), main);
  git(main, "remote", "add", "upstream", path.join(root, "upstream.git"));
  const sync = path.join(root, "sync");
  const run = (...flags) =>
    spawnSync("node", [script, "--no-check", "--worktree", sync, ...flags], {
      cwd: main,
      env,
      encoding: "utf8",
    });
  return { root, sync, git, run, upstreamCommit };
}

test("fork-sync resets the merge it left itself", (t) => {
  const { root, sync, git, run, upstreamCommit } = forkRepos();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run().status, 0);
  const first = git(sync, "rev-parse", "HEAD");
  upstreamCommit();
  const second = run();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  // A fresh merge of the new upstream onto fork main, not on top of the first one.
  assert.notEqual(git(sync, "rev-parse", "HEAD"), first);
  assert.equal(git(sync, "rev-parse", "HEAD^1"), git(sync, "rev-parse", "origin/main"));
  assert.equal(git(sync, "rev-parse", "HEAD^2"), git(sync, "rev-parse", "upstream/main"));
});

test("fork-sync refuses to reset a hand-made commit", (t) => {
  const { root, sync, git, run } = forkRepos();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run().status, 0);
  writeFileSync(path.join(sync, "a.txt"), "resolved by hand\n");
  git(sync, "commit", "--quiet", "-am", "fix what upstream broke");
  const hand = git(sync, "rev-parse", "HEAD");
  const result = run();
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /fix what upstream broke/);
  assert.match(result.stdout, /--apply --resume/);
  assert.match(result.stdout, /--discard-local/);
  assert.equal(git(sync, "rev-parse", "HEAD"), hand);
});

test("fork-sync refuses to reset uncommitted changes", (t) => {
  const { root, sync, run } = forkRepos();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run().status, 0);
  writeFileSync(path.join(sync, "a.txt"), "half done\n");
  const result = run();
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /a\.txt/);
  assert.equal(readFileSync(path.join(sync, "a.txt"), "utf8"), "half done\n");
});

test("fork-sync --discard-local resets hand-made work", (t) => {
  const { root, sync, git, run } = forkRepos();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run().status, 0);
  writeFileSync(path.join(sync, "a.txt"), "resolved by hand\n");
  git(sync, "commit", "--quiet", "-am", "fix what upstream broke");
  const result = run("--discard-local");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(git(sync, "log", "--format=%s", "HEAD"), /fix what upstream broke/);
  assert.equal(readFileSync(path.join(sync, "a.txt"), "utf8"), "base\n");
});

test("fork-sync keeps a hand resolution whose --resume run failed", (t) => {
  const { root, sync, git, run } = forkRepos();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(run().status, 0);
  writeFileSync(path.join(sync, "a.txt"), "resolved by hand\n");
  git(sync, "commit", "--quiet", "-am", "fix what upstream broke");
  const hand = git(sync, "rev-parse", "HEAD");
  // --resume without --no-check: the prepare step fails in this bare repo, like a red fork-check.
  const resumed = spawnSync("node", [script, "--worktree", sync, "--resume"], {
    cwd: path.join(root, "main"),
    env: { ...process.env, HOME: path.join(root, "home") },
    encoding: "utf8",
  });
  assert.equal(resumed.status, 1, resumed.stdout + resumed.stderr);
  const nightly = run();
  assert.equal(nightly.status, 3, nightly.stdout + nightly.stderr);
  assert.equal(git(sync, "rev-parse", "HEAD"), hand);
});

function keepsWorkByHand(t, steps) {
  const { root, sync, git, run, upstreamCommit } = forkRepos();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(sync, "a.txt");
  const state = () => [
    git(sync, "rev-parse", "HEAD", "refs/heads/fork-sync"),
    git(sync, "status", "--porcelain"),
  ];
  let byHand = false;
  const syncNow = () => {
    const before = byHand ? state() : null;
    const result = run();
    assert.equal(result.status, byHand ? 3 : 0, result.stdout + result.stderr);
    if (byHand) assert.deepEqual(state(), before);
    else assert.equal(git(sync, "rev-parse", "HEAD^2"), git(sync, "rev-parse", "upstream/main"));
  };
  syncNow();
  for (const [index, what] of steps.entries()) {
    if (what === "sync") syncNow();
    if (what === "new work upstream") upstreamCommit();
    if (!what.includes("by hand")) continue;
    byHand = true;
    writeFileSync(file, `by hand ${index}\n`);
    if (what === "edit by hand") continue;
    git(sync, "commit", "--quiet", "-am", "resolved");
    if (what === "commit by hand") continue;
    // The commit is now only on the fork-sync branch.
    git(sync, "branch", "--force", "kept", "HEAD");
    git(sync, "checkout", "--quiet", "--detach", "HEAD~1");
    git(sync, "update-ref", "refs/heads/fork-sync", "kept");
    git(sync, "branch", "--quiet", "-D", "kept");
  }
  syncNow();
}

test("rule: fork-sync never throws away work I did by hand, and always replaces its own", (t) => {
  const step = constantFrom(
    "commit by hand",
    "commit by hand and look at the merge before it",
    "edit by hand",
    "new work upstream",
    "sync",
  );
  assertProperty(
    property(array(step, { minLength: 1, maxLength: 3 }), (steps) => keepsWorkByHand(t, steps)),
    { interruptAfterTimeLimit: 60_000, numRuns: 8 },
  );
});

test("fork-sync keeps a commit by hand while the merge before it is checked out", (t) => {
  keepsWorkByHand(t, ["commit by hand and look at the merge before it"]);
});
