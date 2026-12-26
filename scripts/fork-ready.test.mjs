import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkVerdict,
  openEntries,
  planMerge,
  proposeFeature,
  readyMessage,
  readyProblems,
  setEntry,
  shipsIn,
} from "./fork-ready-lib.mjs";

const HANDOFF = `# Handoff

## Open

### #7 feat/seven

- status: ready
- note: keep $& and #8 as they are

### #8 fix/eight

- status: wip
- note: none

## Merged

- #6 fix/six: merge abc, 2026-12-01
`;

test("marking a PR ready changes only its own entry", () => {
  const next = setEntry(
    HANDOFF,
    { pr: 8, branch: "fix/eight" },
    { status: "ready", check: "green $&" },
  );
  assert.equal(
    next,
    HANDOFF.replace(
      "- status: wip\n- note: none\n",
      () => "- status: ready\n- note: none\n- check: green $&\n",
    ),
  );
});

test("a new entry lands under Open and is read back", () => {
  const next = setEntry(HANDOFF, { pr: 80, branch: "fix/eighty" }, { status: "wip" });
  assert.deepEqual(
    openEntries(next).map(({ pr, status }) => [pr, status]),
    [
      [80, "wip"],
      [7, "ready"],
      [8, "wip"],
    ],
  );
  assert.ok(next.endsWith(HANDOFF.slice(HANDOFF.indexOf("### #7"))));
});

test("a branch that only touched a package's tests ships nowhere", () => {
  assert.match(shipsIn(["packages/server/src/a.test.ts", "scripts/b.mjs"]), /^nothing/);
  assert.equal(shipsIn(["packages/server/src/a.ts"]), "daemon");
});

test("an exit 0 without a PASS line is not a pass", () => {
  assert.equal(checkVerdict(0, ""), "not-checked");
  assert.equal(checkVerdict(0, "log\n## Fork check: PASS (GitHub Actions)\n"), "pass");
  assert.equal(checkVerdict(0, "PASS: these exact files already passed in https://x"), "pass");
  assert.equal(checkVerdict(1, "Error: gh pr view 9"), "not-checked");
  assert.equal(checkVerdict(1, "## Fork check: FAIL (GitHub Actions)"), "fail");
});

test("a branch that moved during its check is not called ready", () => {
  const message = readyMessage({
    verdict: "pass",
    pr: 8,
    included: [7],
    output: "PASS",
    moved: true,
    rerun: "again",
    logPath: "/x",
  });
  assert.match(message, /^#8 is NOT ready/);
});

test("the check takes in every ready PR that merges and names the one that clashes", () => {
  const merge = (sha, ref) =>
    ref === "clash" ? { conflicts: ["a.ts"] } : { sha: `${sha}+${ref}` };
  const others = [
    { pr: 5, ref: "clash" },
    { pr: 7, ref: "seven" },
  ];
  assert.deepEqual(planMerge({ base: "main", own: { ref: "own" }, others, merge }), {
    included: [7],
    left: [{ pr: 5, conflicts: ["a.ts"] }],
  });
  assert.deepEqual(planMerge({ base: "main", own: { ref: "clash" }, others, merge }), {
    ownConflicts: ["a.ts"],
  });
});

test("a proposed feature file splits browser specs from tests and asks for a reason when empty", () => {
  const files = ["packages/app/e2e/browser/a.spec.ts", "scripts/b.test.mjs", "docs/c.md"];
  assert.deepEqual(proposeFeature({ pr: 9, title: "t", files }), {
    pr: 9,
    title: "t",
    tests: ["scripts/b.test.mjs"],
    e2e: ["packages/app/e2e/browser/a.spec.ts"],
  });
  const feature = proposeFeature({ pr: 9, title: "t", files: ["docs/c.md"] });
  const problems = readyProblems({
    dirty: [],
    body: "x".repeat(200),
    files,
    feature,
    featureErrors: [],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /untested/);
});

test("everything a PR lacks is named at once", () => {
  const problems = readyProblems({
    dirty: ["M a.ts"],
    body: "short",
    files: ["packages/app/src/a.ts"],
    feature: { pr: 9, tests: [] },
    featureErrors: ["#9 lists no tests"],
  });
  assert.equal(problems.length, 4);
});
