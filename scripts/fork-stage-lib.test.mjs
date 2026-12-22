import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readJson, skipReason, stageKey, takeStage, writeJson } from "./fork-stage-lib.mjs";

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
  const assets = [{ tag: "mac-updates", name: "app-1.tgz" }];
  const removed = [];
  const cancelled = [];
  let stops = 0;
  const take = (wanted) =>
    takeStage({
      key: wanted,
      log: () => {},
      stageFile,
      tryFile,
      stop: () => (stops += 1),
      remove: (list) => removed.push(...list),
      cancel: (id) => cancelled.push(id),
      poll: 20,
    });
  const save = () =>
    writeJson(stageFile, { keys: ["k", "less"], id: "1", files: [app], assets, iosRun: true });
  return { app, stageFile, tryFile, removed, cancelled, take, save, stops: () => stops };
}

test("the build made ahead is taken once, with its files and uploads left alone", async (t) => {
  const { app, removed, cancelled, take, save } = stageSetup(t);
  save();
  assert.equal((await take("k")).id, "1");
  assert.equal(existsSync(app), true);
  assert.deepEqual([removed, cancelled], [[], []]);
  assert.equal(await take("k"), null);
  save();
  assert.equal((await take("less")).id, "1");
});

test("a build made ahead of something else goes, with its uploads", async (t) => {
  const { app, stageFile, removed, cancelled, take, save } = stageSetup(t);
  save();
  assert.equal(await take("other"), null);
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
  assert.equal(await take("k"), null);
});

test("the same build under way is waited for, another one is stopped", async (t) => {
  const { tryFile, take, save, stops } = stageSetup(t);
  const child = spawn("sleep", ["0.3"]);
  child.on("close", save);
  writeJson(tryFile, { key: "k", tried: true, pid: child.pid });
  assert.equal((await take("k"))?.id, "1");
  assert.equal(stops(), 0);

  writeJson(tryFile, { key: "k", tried: true, pid: process.pid });
  assert.equal(await take("other"), null);
  assert.equal(stops(), 1);
  assert.equal(readJson(tryFile).key, "k");
});
