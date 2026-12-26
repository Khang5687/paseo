import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { isAlive } from "./fork-build-lib.mjs";
import { skipReason, stageKey, takeStage, writeJson } from "./fork-stage-lib.mjs";

const pr = (overrides = {}) => ({
  number: 5,
  title: "fix: x",
  headRefName: "fix/x",
  headRefOid: "aaa",
  baseRefName: "main",
  isDraft: false,
  ...overrides,
});
const key = (overrides, base = "m1", prs = [5]) =>
  stageKey({ base, prs, open: new Map([[5, pr(overrides)]]) });

test("the key changes with main, the branch, the title, the order and the list", () => {
  const same = key({});
  assert.notEqual(key({ headRefOid: "bbb" }), same);
  assert.notEqual(key({ title: "fix: y" }), same);
  assert.notEqual(key({ isDraft: true }), same);
  assert.notEqual(key({}, "m2"), same);
  assert.notEqual(key({}, "m1", [5, 6]), same);
  assert.notEqual(key({}, "m1", [5, 6]), key({}, "m1", [6, 5]));
});

/** A checkout on main, with each branch of `branches` (its files) as origin has it. */
function checkout(t, branches) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-stage-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const done = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  };
  const commit = (files, message) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
    git("add", "--all");
    git("commit", "--quiet", "-m", message);
  };
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  commit({ "a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n", "b.txt": "b\n" }, "base");
  for (const [branch, files] of Object.entries(branches)) {
    git("checkout", "--quiet", "-b", branch, "main");
    commit(files, branch);
    git("update-ref", `refs/remotes/origin/${branch}`, branch);
  }
  git("checkout", "--quiet", "main");
  return { root, git, commit };
}

test("git decides whether a PR merges, whatever GitHub says about it", (t) => {
  const { root, git, commit } = checkout(t, {
    "fix/x": { "a.txt": "ONE\n2\n3\n4\n5\n6\n7\n8\n" },
    "fix/clash": { "a.txt": "1\n2\n3\n4\n5\n6\n7\nCLASH\n", "b.txt": "CLASH\n", "c.txt": "c\n" },
  });
  commit({ "a.txt": "1\n2\n3\n4\n5\n6\n7\nMAIN\n", "b.txt": "MAIN\n" }, "main moved");
  const main = git("rev-parse", "main");
  const reason = (overrides, after) => skipReason(pr(overrides), { root, base: "main", after });

  assert.equal(reason({ mergeable: "CONFLICTING" }), null);
  const clash = { headRefName: "fix/clash", mergeable: "MERGEABLE" };
  assert.equal(reason(clash), "conflicts with main in a.txt, b.txt");
  assert.equal(reason(clash, "#4"), "conflicts with main after #4 in a.txt, b.txt");
  assert.deepEqual([git("rev-parse", "HEAD"), git("status", "--porcelain")], [main, ""]);
});

test("a conflict without a clashing file is a conflict, in git's words", (t) => {
  const { root, git, commit } = checkout(t, {});
  const text = (name) => Array.from({ length: 30 }, (_, line) => `${name} ${line}\n`).join("");
  mkdirSync(path.join(root, "old"));
  commit({ "old/a": text("a"), "old/b": text("b") }, "a folder");
  git("checkout", "--quiet", "-b", "fix/x");
  commit({ "old/c": text("c") }, "adds a file");
  git("update-ref", "refs/remotes/origin/fix/x", "fix/x");
  git("checkout", "--quiet", "main");
  for (const folder of ["one", "two"]) mkdirSync(path.join(root, folder));
  git("mv", "old/a", "one/a");
  git("mv", "old/b", "two/b");
  git("commit", "--quiet", "-m", "splits the folder");

  assert.match(
    skipReason(pr(), { root, base: "main" }),
    /^conflicts with main: CONFLICT \(directory rename split\).* old /,
  );
});

test("a PR that is closed, a draft or against another PR's branch is left out", (t) => {
  const { root } = checkout(t, { "fix/x": { "c.txt": "c\n" } });
  const reason = (info) => skipReason(info, { root, base: "main" });
  assert.equal(reason(pr()), null);
  assert.equal(reason(undefined), "not open");
  assert.equal(reason(pr({ isDraft: true })), "draft");
  assert.equal(reason(pr({ baseRefName: "feat/y" })), "targets feat/y, not main");
});

test("a merge git could not try is an error, not a conflict", (t) => {
  const { root } = checkout(t, {});
  assert.throws(() => skipReason(pr(), { root, base: "main" }), /could not try origin\/fix\/x: \S/);
});

function stageSetup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-stage-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, "app.tgz");
  writeFileSync(app, "app");
  const stageFile = path.join(dir, "stage.json");
  const tryFile = path.join(dir, "stage-try.json");
  const removed = [];
  const cancelled = [];
  const dropped = [];
  const take = (wanted) =>
    takeStage({
      key: wanted,
      log: () => {},
      stageFile,
      tryFile,
      drop: ({ runId }) => dropped.push(runId),
      remove: (list) => removed.push(...list),
      cancel: (id) => cancelled.push(id),
      poll: 20,
    });
  const assets = [{ tag: "mac-updates", name: "app-1.tgz" }];
  const save = () =>
    writeJson(stageFile, { key: "k", id: "1", files: [app], assets, iosRun: true });
  return { app, stageFile, tryFile, removed, cancelled, dropped, take, save };
}

test("the build made ahead is taken once, with its files and uploads left alone", async (t) => {
  const { app, removed, cancelled, take, save } = stageSetup(t);
  save();
  assert.equal((await take("k")).staged.id, "1");
  assert.equal(existsSync(app), true);
  assert.deepEqual([removed, cancelled], [[], []]);
  assert.deepEqual(await take("k"), {});
});

test("a build made ahead of something else goes, with its uploads", async (t) => {
  const { app, stageFile, removed, cancelled, take, save } = stageSetup(t);
  save();
  assert.deepEqual(await take("other"), {});
  assert.equal(existsSync(app), false);
  assert.equal(existsSync(stageFile), false);
  assert.deepEqual(
    removed.map(({ name }) => name),
    ["app-1.tgz"],
  );
  assert.deepEqual(cancelled, ["1"]);
});

test("a build made ahead that lost a file is not used", async (t) => {
  const { app, take, save } = stageSetup(t);
  save();
  rmSync(app);
  assert.deepEqual(await take("k"), {});
});

test("a run GitHub still works on is taken over once, or stopped when it is of something else", async (t) => {
  const { tryFile, cancelled, dropped, take } = stageSetup(t);
  const going = { key: "k", id: "2", runId: 7, iosRun: true, pid: null };
  writeJson(tryFile, going);
  assert.deepEqual(await take("k"), { going });
  assert.deepEqual([dropped, cancelled, await take("k")], [[], [], {}]);

  writeJson(tryFile, going);
  assert.deepEqual(await take("other"), {});
  assert.deepEqual([dropped, cancelled], [[7], ["2"]]);
});

test("a failed run is not taken over", async (t) => {
  const { tryFile, dropped, take } = stageSetup(t);
  writeJson(tryFile, { key: "k", id: "2", runId: 7, ended: true, pid: null });
  assert.deepEqual(await take("k"), {});
  assert.deepEqual(dropped, []);
});

test("a pass that finishes the same build is waited for, one of another build is stopped", async (t) => {
  const { tryFile, dropped, take, save } = stageSetup(t);
  const same = spawn("sleep", ["0.3"]);
  same.on("close", () => {
    save();
    rmSync(tryFile);
  });
  writeJson(tryFile, { key: "k", id: "1", runId: 7, pid: same.pid });
  assert.equal((await take("k")).staged?.id, "1");
  assert.deepEqual(dropped, []);

  const other = spawn("sleep", ["30"]);
  writeJson(tryFile, { key: "k", id: "1", runId: 7, pid: other.pid });
  assert.deepEqual(await take("other"), {});
  assert.equal(isAlive(other.pid), false);
  assert.deepEqual(dropped, [7]);
});

test("a pass that still starts another build is left to write down its run", async (t) => {
  const { tryFile, dropped, take } = stageSetup(t);
  const starting = spawn("sleep", ["0.3"]);
  starting.on("close", () => writeJson(tryFile, { key: "k", id: "1", runId: 9, pid: null }));
  writeJson(tryFile, { key: "k", pid: starting.pid });
  assert.deepEqual(await take("other"), {});
  assert.deepEqual(dropped, [9]);
});
