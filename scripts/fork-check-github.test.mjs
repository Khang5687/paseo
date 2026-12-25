import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  findCheckRun,
  findTreeRuns,
  makeWay,
  planNextBuild,
  practiceMerge,
} from "./fork-check-github.mjs";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
} from "./property-tests.mjs";

const stamp = "2026-12-20T162858Z";
const dispatchedAt = Date.parse("2026-12-20T16:29:53Z");
const ourRun = {
  databaseId: 50650543565,
  createdAt: "2026-12-20T16:29:57Z",
  displayTitle: `Fork check ${stamp}`,
  url: "https://github.com/o/r/actions/runs/50650543565",
};
const olderRun = {
  databaseId: 1,
  createdAt: "2026-12-20T15:58:42Z",
  displayTitle: "Fork check 2026-12-20T155749Z",
  url: "https://github.com/o/r/actions/runs/1",
};

function fakeGh(answers) {
  const calls = [];
  const runGh = (args) => {
    calls.push(args);
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    return answer instanceof Error
      ? { ok: false, out: "", err: `${answer.message}\nmore detail` }
      : { ok: true, out: JSON.stringify(answer), err: "" };
  };
  return { runGh, calls };
}

const find = (runGh, logs) =>
  findCheckRun({
    repo: "o/r",
    stamp,
    dispatchedAt,
    attempts: 3,
    log: (line) => logs.push(line),
    runGh,
    waitMs: 0,
  });

test("the run is found as soon as a list call shows it", async () => {
  const { runGh, calls } = fakeGh([[olderRun], [ourRun, olderRun]]);
  const logs = [];
  assert.deepEqual(await find(runGh, logs), ourRun);
  assert.equal(calls.length, 2);
  assert.deepEqual(logs, []);
});

test("every failed list call is logged with the first line of its error", async () => {
  const { runGh } = fakeGh([new Error("HTTP 502: Bad Gateway"), [ourRun]]);
  const logs = [];
  assert.deepEqual(await find(runGh, logs), ourRun);
  assert.deepEqual(logs, ["gh run list failed: HTTP 502: Bad Gateway"]);
});

test("a run the polls never matched is still found by the last lookup by title", async () => {
  // The polls fail; the last lookup (no event or time filter) sees the run with a skewed clock.
  const skewed = { ...ourRun, createdAt: "2026-12-20T16:27:00Z" };
  const { runGh, calls } = fakeGh([
    new Error("HTTP 503"),
    new Error("HTTP 503"),
    [skewed, olderRun],
    [skewed, olderRun],
  ]);
  const logs = [];
  assert.deepEqual(await find(runGh, logs), skewed);
  assert.equal(calls.length, 4);
  const last = calls.at(-1);
  assert.ok(!last.includes("--event"), "the last lookup has no event filter");
  assert.equal(logs.length, 3);
  assert.match(logs.at(-1), /only on the last lookup by title/);
});

test("no run with the stamp means null, never another build's run", async () => {
  const { runGh } = fakeGh([[olderRun]]);
  assert.equal(await find(runGh, []), null);
});

test("when GitHub does not answer, no earlier pass is assumed", () => {
  const { runGh } = fakeGh([new Error("HTTP 502: Bad Gateway")]);
  const logs = [];
  const tree = "a".repeat(40);
  assert.deepEqual(findTreeRuns({ repo: "o/r", tree, log: (line) => logs.push(line), runGh }), {
    passed: null,
    going: null,
    failed: null,
  });
  assert.deepEqual(logs, ["could not look for an earlier check: HTTP 502: Bad Gateway"]);
});

test("a build's check stops only the checks that can wait, and never the one it joins", () => {
  const run = (databaseId, displayTitle, status = "in_progress") => ({
    databaseId,
    displayTitle: `Fork check ${displayTitle}`,
    status,
    url: "u",
  });
  const { runGh, calls } = fakeGh([
    [
      run(1, "ahead-2026-12-22T222938Z tree abc"),
      run(2, "yield-pr-7-2026-12-22T222938Z tree def", "queued"),
      run(3, "yield-pr-8-2026-12-22T222938Z tree abd", "completed"),
      run(4, "yield-pr-9-2026-12-22T222938Z tree abe"),
      run(5, "pr-10-2026-12-22T222938Z"),
      run(6, "2026-12-22T222938Z"),
      { ...run(7, ""), displayTitle: "Lab yield-1" },
    ],
  ]);
  makeWay({ repo: "o/r", keep: 4, log: () => {}, runGh });
  const cancelled = calls.filter((args) => args[1] === "cancel").map((args) => args[2]);
  assert.deepEqual(cancelled, ["1", "2"]);
});

/** A repo with main and one branch per entry of `branches`, each changing files off main. */
function repoWithBranches(t, branches) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-check-github-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = (files, message) => {
    for (const [file, content] of Object.entries(files)) {
      writeFileSync(path.join(root, file), content);
    }
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
  };
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  commit({ "a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n" }, "base");
  for (const [branch, files] of Object.entries(branches)) {
    git("checkout", "--quiet", "-b", branch, "main");
    commit(files, branch);
  }
  git("checkout", "--quiet", "main");
  return { root, git };
}

test("the practice merge has the tree and the history the build's own merges get", (t) => {
  const { root, git } = repoWithBranches(t, {
    one: { "a.txt": "ONE\n2\n3\n4\n5\n6\n7\n8\n" },
    two: { "a.txt": "1\n2\n3\n4\n5\n6\n7\nTWO\n", "b.txt": "b" },
  });
  const prs = ["one", "two"].map((branch, index) => ({
    pr: String(index + 1),
    title: branch,
    head: git("rev-parse", branch),
  }));
  const { sha } = practiceMerge({ root, base: git("rev-parse", "main"), prs });
  for (const { pr, title } of prs)
    git("merge", "--quiet", "--no-ff", title, "-m", `Merge #${pr}: ${title}`);
  assert.equal(git("rev-parse", `${sha}^{tree}`), git("rev-parse", "HEAD^{tree}"));
  assert.equal(
    git("log", "--first-parent", "--format=%s", sha),
    git("log", "--first-parent", "--format=%s", "HEAD"),
  );
});

test("a PR that conflicts is named and nothing is made", (t) => {
  const { root, git } = repoWithBranches(t, {
    one: { "a.txt": "ONE\n" },
    two: { "a.txt": "TWO\n" },
  });
  const prs = [
    { pr: "1", title: "one", head: git("rev-parse", "one") },
    { pr: "2", title: "two", head: git("rev-parse", "two") },
  ];
  const result = practiceMerge({ root, base: git("rev-parse", "main"), prs });
  assert.equal(result.sha, undefined);
  assert.match(result.conflict, /#2 does not merge: .*a\.txt/s);
});

test("the next build takes upstream first, skips what conflicts and what main has", (t) => {
  const { root, git } = repoWithBranches(t, {
    up: { "up.txt": "new upstream file" },
    clash: { "a.txt": "UPSTREAM\n" },
    one: { "a.txt": "ONE\n2\n3\n4\n5\n6\n7\n8\n" },
    two: { "a.txt": "TWO\n2\n3\n4\n5\n6\n7\n8\n" },
    three: { "c.txt": "c" },
    done: { "a.txt": "1\n2\n3\n4\n5\n6\n7\nDONE\n" },
  });
  git("merge", "--quiet", "--no-ff", "done", "-m", "Merge #4: done");
  const prs = ["one", "two", "three", "done"].map((branch, index) => ({
    pr: index + 1,
    title: branch,
    head: git("rev-parse", branch),
  }));
  const base = git("rev-parse", "main");
  const next = planNextBuild({ root, base, upstream: git("rev-parse", "up"), prs });
  assert.deepEqual([next.included, next.left], [[1, 3], ["#2"]]);
  for (const branch of ["up", "one", "three"])
    git("merge", "--quiet", "--no-ff", "--no-edit", branch);
  assert.equal(git("rev-parse", `${next.sha}^{tree}`), git("rev-parse", "HEAD^{tree}"));

  const clash = planNextBuild({ root, base, upstream: git("rev-parse", "clash"), prs });
  assert.deepEqual(
    [clash.included, clash.left],
    [
      [1, 3],
      ["upstream", "#2"],
    ],
  );
});

test("rule: a check GitHub did start is found, however often GitHub fails to answer before that", async () => {
  const answer = constantFrom("no answer", "nothing yet", "the run");
  const looks = array(answer, { minLength: 3, maxLength: 3 });
  const oneMoreLook = constantFrom("nothing yet", "the run");
  // GitHub's clock against the one of the machine that asks.
  const clockOffMs = integer({ min: -600_000, max: 600_000 });
  await assertProperty(
    asyncProperty(looks, oneMoreLook, clockOffMs, async (first, last, offMs) => {
      const run = { ...ourRun, createdAt: new Date(dispatchedAt + offMs).toISOString() };
      const answers = [...first, last];
      const { runGh } = fakeGh(
        answers.map((what) => {
          if (what === "no answer") return new Error("HTTP 502");
          return what === "the run" ? [olderRun, run] : [olderRun];
        }),
      );
      const logs = [];
      const found = await find(runGh, logs);
      if (last === "the run") assert.deepEqual(found, run);
      // Another check's run is never taken for this one.
      assert.notEqual(found?.databaseId, olderRun.databaseId);
      const failed = logs.filter((line) => line.startsWith("gh run list failed: HTTP 502"));
      if (found === null)
        assert.equal(failed.length, first.filter((a) => a === "no answer").length);
    }),
  );
});
