import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { newestKept, restoreTimes, saveTimes, trackedIn } from "./fork-kept.mjs";

test("newestKept takes only what the repo's own runs of the branch made", () => {
  const artifact = (id, created_at, run = {}, expired = false) => ({
    id,
    created_at,
    expired,
    workflow_run: { head_branch: "main", repository_id: 1, head_repository_id: 1, ...run },
  });
  const all = [
    artifact("old", "2026-12-01T00:00:00Z"),
    artifact("newest", "2026-12-02T00:00:00Z"),
    artifact("other branch", "2026-12-03T00:00:00Z", { head_branch: "x" }),
    artifact("pull request of a fork", "2026-12-04T00:00:00Z", { head_repository_id: 2 }),
    artifact("expired", "2026-12-05T00:00:00Z", {}, true),
  ];
  assert.equal(newestKept(all).id, "newest");
  assert.equal(newestKept(all, { branch: "x" }).id, "other branch");
  assert.equal(newestKept(all.slice(2)), undefined);
});

test("trackedIn finds a tracked file in a kept folder, and ignores folders outside", (t) => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "fork-kept-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "repo");
  for (const folder of ["vendor/generated", "vendor/downloaded"]) {
    mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(path.join(root, folder, "file"), "1");
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "vendor/generated"], { cwd: root });
  assert.deepEqual(trackedIn([path.join(root, "vendor")], root), ["vendor/generated/file"]);
  assert.deepEqual(trackedIn([path.join(root, "vendor/downloaded"), dir], root), []);
});

test("restoreTimes gives an unchanged source its old time and a changed one a new time", (t) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "fork-kept-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (name) => path.join(root, "packages", name);
  const seconds = (name) => statSync(at(name)).mtimeMs / 1000;
  mkdirSync(at(""));
  mkdirSync(path.join(root, "node_modules"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const write = (name, text) => {
    writeFileSync(at(name), text);
    execFileSync("git", ["add", at(name)], { cwd: root });
  };
  write("same.cpp", "1");
  write("changed.cpp", "1");
  assert.equal(restoreTimes(root, 1000), 0);
  saveTimes(root);
  write("changed.cpp", "2");
  write("new.cpp", "1");
  utimesSync(at("same.cpp"), 3000, 3000);
  assert.equal(restoreTimes(root, 2000), 1);
  assert.deepEqual(["same.cpp", "changed.cpp", "new.cpp"].map(seconds), [1000, 2000, 2000]);
});
