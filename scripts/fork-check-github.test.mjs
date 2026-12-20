import assert from "node:assert/strict";
import { test } from "node:test";
import { findCheckRun } from "./fork-check-github.mjs";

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
