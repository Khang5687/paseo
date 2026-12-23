import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { newestKept, trackedIn } from "./fork-kept.mjs";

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
