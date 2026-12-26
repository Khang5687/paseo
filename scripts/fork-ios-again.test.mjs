import assert from "node:assert/strict";
import { test } from "node:test";
import { nextInputs } from "./fork-ios-again.mjs";

const inputs = { sha: "abc", build: "b", force: false, ahead: true, tries: 2, fresh: false };

test("a build whose Mac job still waits starts again with the same inputs, one try later", () => {
  assert.deepEqual(nextInputs("no-mac", inputs, { macJob: "queued" }), { ...inputs, tries: 3 });
});

test("a build that has its Mac goes on", () => {
  assert.equal(nextInputs("no-mac", inputs, { macJob: "in_progress" }), null);
});

test("a failed build is tried without the kept folders, and only once", () => {
  const next = nextInputs("failed", inputs);
  assert.deepEqual(next, { ...inputs, fresh: true, tries: 0 });
  assert.equal(nextInputs("failed", next), null);
});
