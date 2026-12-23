import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  mergeable: "MERGEABLE",
  ...overrides,
});
const key = (overrides, base = "m1", prs = [5]) =>
  stageKey({ base, prs, open: new Map([[5, pr(overrides)]]) });

test("the key changes with main, the branch, the title, the order and the list", () => {
  const same = key({});
  assert.equal(key({ mergeable: "UNKNOWN" }), same);
  assert.notEqual(key({ headRefOid: "bbb" }), same);
  assert.notEqual(key({ title: "fix: y" }), same);
  assert.notEqual(key({ isDraft: true }), same);
  assert.notEqual(key({}, "m2"), same);
  assert.notEqual(key({}, "m1", [5, 6]), same);
  assert.notEqual(key({}, "m1", [5, 6]), key({}, "m1", [6, 5]));
});

test("only an open PR against main that GitHub can merge is built", () => {
  assert.equal(skipReason(pr()), null);
  assert.equal(skipReason(undefined), "not open");
  assert.equal(skipReason(pr({ isDraft: true })), "draft");
  assert.match(skipReason(pr({ baseRefName: "feat/y" })), /targets feat\/y/);
  assert.match(skipReason(pr({ mergeable: "CONFLICTING" })), /CONFLICTING/);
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
