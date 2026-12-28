import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  androidCompileErrors,
  androidCompileTasks,
  conflictBlocks,
  everyTestFile,
  FEATURES_DIR,
  featureVerdicts,
  forkOwnersAt,
  loadFeatures,
  parseBlameOwners,
  parseHunks,
  memAvailableGb,
  parseNameStatusLog,
  pickE2eWorkers,
  planShards,
  planTestRuns,
  playwrightFileResults,
  playwrightFileSeconds,
  playwrightRetried,
  riskReport,
  touchesAndroidCode,
  unlistedSpecs,
  validateFeatures,
  vitestFailure,
  vitestFileResults,
  vitestFileSeconds,
} from "./fork-lib.mjs";
import {
  array,
  assert as assertProperty,
  boolean,
  constant,
  jsonValue,
  oneof,
  option,
  property,
  string,
} from "./property-tests.mjs";

const checkScript = path.join(import.meta.dirname, "fork-check.mjs");

const queue = {
  pr: 58,
  title: "keep images on queued messages",
  tests: ["packages/app/src/composer/daemon-queue.test.ts"],
  e2e: ["packages/app/e2e/browser/queue-controls.spec.ts"],
};
const relay = {
  pr: 57,
  title: "relay hello rejection",
  tests: ["packages/server/src/server/websocket-server.relay-reconnect.test.ts"],
};
const docs = { pr: 8, title: "handoff docs", untested: "docs only", tests: [] };

test("a test upstream deleted fails validation", () => {
  const exists = (file) => file !== queue.tests[0];
  assert.deepEqual(validateFeatures([queue, relay, docs], { exists, mergedPrs: [] }), [
    "#58: test packages/app/src/composer/daemon-queue.test.ts no longer exists (moved or deleted upstream?).",
  ]);
});

test("a merged fork PR without an entry, or an entry with nothing guarding it, fails", () => {
  const bare = { pr: 60, title: "new feature", tests: [] };
  const errors = validateFeatures([queue, bare], {
    exists: () => true,
    mergedPrs: [58, 59, 60],
  });
  assert.deepEqual(errors, [
    "#59 is merged on main but has no scripts/fork-features/59.json.",
    '#60 lists no tests and no "untested" reason.',
  ]);
});

test("retired features are neither validated nor run", () => {
  const retired = { ...queue, retired: "upstream shipped its own" };
  assert.deepEqual(validateFeatures([retired], { exists: () => false, mergedPrs: [58] }), []);
  assert.deepEqual(featureVerdicts([retired], new Map()), []);
});

test("test runs split by package, with app browser tests in the browser project", () => {
  const runs = planTestRuns([
    "packages/app/src/a.test.ts",
    "packages/app/src/b.browser.test.tsx",
    "packages/server/src/c.test.ts",
    "plugins/muse-provider/test/provider.test.ts",
    "scripts/fork-lib.test.mjs",
    "packages/app/src/a.test.ts",
  ]);
  assert.deepEqual(
    runs.map((run) => [run.kind, run.cwd, run.project, run.files]),
    [
      ["vitest", "packages/app", "unit", ["packages/app/src/a.test.ts"]],
      ["vitest", "packages/app", "browser", ["packages/app/src/b.browser.test.tsx"]],
      ["vitest", "packages/server", undefined, ["packages/server/src/c.test.ts"]],
      ["vitest", "plugins", undefined, ["plugins/muse-provider/test/provider.test.ts"]],
      ["node-test", ".", undefined, ["scripts/fork-lib.test.mjs"]],
    ],
  );
});

test("a full run takes every test that needs only the code, and the named ones that need more", () => {
  const unit = [
    "packages/app/src/a.test.ts",
    "packages/app/src/b.browser.test.tsx",
    "packages/server/src/c.posix.test.ts",
    "packages/website/src/d.test.tsx",
    "plugins/muse-provider/test/provider.test.ts",
    "packages/desktop/scripts/e.test.mjs",
    "scripts/fork-lib.test.mjs",
    "packages/server/src/server/makes-repos.e2e.test.ts",
    "packages/cli/tests/01-foundation.test.ts",
  ];
  const named = ["packages/server/src/server/f.local.e2e.test.ts"];
  const other = [
    "packages/server/src/server/throughput.perf.e2e.test.ts",
    "packages/server/src/server/login.real.e2e.test.ts",
    "packages/server/src/server/model.local.e2e.test.ts",
    "packages/app/src/page.live.test.tsx",
    "packages/app/e2e/browser/composer.spec.ts",
    "packages/cli/tests/15-provider.test.ts",
    "packages/cli/tests/e2e/permissions.test.ts",
    "packages/app/src/a.ts",
    "packages/app/src/a.test.ts.snap",
    "",
  ];
  assert.deepEqual(everyTestFile([...other, ...unit, ...named], named), [...unit, ...named]);
});

test("a full run takes the browser specs no PR lists, but none that needs a login or measures speed", () => {
  const spec = (name) => `packages/app/e2e/browser/${name}.spec.ts`;
  const files = [
    spec("welcome"),
    spec("composer"),
    spec("rewind-flow.claude.real"),
    spec("terminal-performance"),
    "packages/app/e2e/support/global-setup.ts",
    "packages/desktop/e2e/renderer.spec.ts",
    "packages/app/src/a.test.ts",
  ];
  assert.deepEqual(unlistedSpecs(files, [spec("composer")]), [spec("welcome")]);
});

test("the website, and scripts written for Vitest, run at the root; node --test takes its own files", () => {
  const runs = planTestRuns(
    [
      "packages/website/src/a.test.ts",
      "packages/x/b.test.mjs",
      "packages/x/c.test.ts",
      "scripts/stamp-rollout.test.mjs",
    ],
    (file) => file === "packages/x/b.test.mjs",
  );
  assert.deepEqual(
    runs.map((run) => [run.kind, run.cwd, run.files]),
    [
      ["vitest", ".", ["packages/website/src/a.test.ts", "scripts/stamp-rollout.test.mjs"]],
      ["node-test", ".", ["packages/x/b.test.mjs"]],
      ["vitest", "packages/x", ["packages/x/c.test.ts"]],
    ],
  );
});

test("a test file missing from the runner's report counts as failed", () => {
  const report = {
    testResults: [
      {
        name: "/repo/packages/app/src/a.test.ts",
        status: "passed",
        assertionResults: [{ status: "passed" }],
      },
    ],
  };
  const results = vitestFileResults(report, "/repo", [
    "packages/app/src/a.test.ts",
    "packages/app/src/crashed.test.ts",
  ]);
  assert.deepEqual(
    [...results],
    [
      ["packages/app/src/a.test.ts", true],
      ["packages/app/src/crashed.test.ts", false],
    ],
  );
  assert.equal(vitestFileResults(null, "/repo", ["x.test.ts"]).get("x.test.ts"), false);
});

test("a file Vitest calls passed without running a test in it counts as failed", () => {
  // What Vitest writes for every browser file when Chromium is missing.
  const report = {
    testResults: [
      { name: "/repo/packages/app/src/a.browser.test.tsx", status: "passed", assertionResults: [] },
    ],
  };
  const file = "packages/app/src/a.browser.test.tsx";
  assert.equal(vitestFileResults(report, "/repo", [file]).get(file), false);
});

test("a file that failed says which test, how long it took and why", () => {
  const failed = {
    title: "slow one",
    status: "failed",
    duration: 32_661,
    failureMessages: ["Error: STACK_TRACE_ERROR\n    at a.test.ts:3"],
  };
  const message = "\u001b[31mAssertionError: expected 1 to be 2\u001b[39m\n    at c.test.ts:3";
  const wrong = { title: "sum", status: "failed", duration: 400, failureMessages: [message] };
  const report = {
    testResults: [
      { name: "/repo/a.test.ts", assertionResults: [{ title: "fine", status: "passed" }, failed] },
      { name: "/repo/c.test.ts", assertionResults: [wrong] },
      { name: "/repo/b.test.ts", assertionResults: [], message: "Cannot find module 'x'\nstack" },
    ],
  };
  const why = (file) => vitestFailure(report, "/repo", file);
  assert.equal(why("a.test.ts"), '"slow one" (33 s, ran into its time limit)');
  assert.equal(why("c.test.ts"), '"sum" (0 s, AssertionError: expected 1 to be 2)');
  assert.equal(why("b.test.ts"), "(Cannot find module 'x')");
  assert.equal(why("crashed.test.ts"), "(no result)");
});

test("the seconds of a Vitest run are shared out by test time and add up to the run", () => {
  const report = {
    testResults: [
      { name: "/repo/a.test.ts", startTime: 0, endTime: 8_500 },
      { name: "/repo/b.test.ts", startTime: 0, endTime: 500 },
    ],
  };
  const seconds = vitestFileSeconds(report, "/repo", 5);
  assert.equal(seconds.get("a.test.ts") + seconds.get("b.test.ts"), 5);
  assert.equal(seconds.get("a.test.ts") / seconds.get("b.test.ts"), 9);
});

test("a spec's seconds are its tests' last tries, nested describes included", () => {
  const spec = (...durations) => ({
    ok: true,
    tests: [{ results: durations.map((duration) => ({ duration })) }],
  });
  const report = {
    suites: [
      { file: "a.spec.ts", specs: [spec(30_000, 4_000)], suites: [{ specs: [spec(2_000)] }] },
    ],
  };
  assert.deepEqual([...playwrightFileSeconds(report, "e2e")], [["e2e/a.spec.ts", 6]]);
});

test("a spec that passed only on its second try is named, with the first try's cost and error", () => {
  const message = "\u001b[31mTest timeout of 240000ms exceeded.\u001b[39m\nat a.spec.ts:3";
  const failed = { status: "timedOut", duration: 240_100, errors: [{ message }] };
  const passed = { status: "passed", duration: 9_000, errors: [] };
  const spec = (title, ...results) => ({ title, tests: [{ results }] });
  const report = {
    suites: [
      {
        file: "a.spec.ts",
        specs: [spec("first try", passed), spec("never", failed, failed)],
        suites: [{ specs: [spec("second try", failed, passed)] }],
      },
    ],
  };
  assert.deepEqual(playwrightRetried(report, "e2e"), [
    'e2e/a.spec.ts "second try" (240 s, Test timeout of 240000ms exceeded.)',
  ]);
});

test("the shards hold every file exactly once, for any count and any known times", () => {
  const files = Array.from({ length: 37 }, (_, index) => `t${index}.test.ts`);
  const seconds = Object.fromEntries(files.slice(0, 20).map((file, index) => [file, index ** 2]));
  for (const count of [1, 2, 7, 40]) {
    const shards = planShards(
      [...files, files[0]],
      { ...seconds, "deleted.test.ts": 999 },
      count,
      3,
    );
    assert.equal(shards.length, count);
    assert.deepEqual(shards.flat().sort(), [...files].sort());
  }
});

test("every machine computes the same shards whatever order it lists the files in", () => {
  const files = ["a", "b", "c", "d", "e"];
  assert.deepEqual(
    planShards(files, { a: 5 }, 2, 1),
    planShards(files.toReversed(), { a: 5 }, 2, 1),
  );
});

test("one long file gets a shard of its own while the short ones share", () => {
  const shards = planShards(["long", "x", "y", "z"], { long: 90, x: 30, y: 30, z: 30 }, 2, 1);
  assert.deepEqual(shards, [["long"], ["x", "y", "z"]]);
});

test("a spec file fails if any test in any nested describe failed", () => {
  const report = {
    suites: [
      {
        file: "queue-controls.spec.ts",
        specs: [{ ok: true }],
        suites: [{ specs: [{ ok: false }] }],
      },
      { file: "skins.spec.ts", specs: [{ ok: true }] },
    ],
  };
  const results = playwrightFileResults(report, "packages/app/e2e/browser", [
    "packages/app/e2e/browser/queue-controls.spec.ts",
    "packages/app/e2e/browser/skins.spec.ts",
  ]);
  assert.deepEqual([...results.values()], [false, true]);
});

test("a spec file missing from Playwright's report counts as failed", () => {
  const report = { suites: [{ file: "skins.spec.ts", specs: [{ ok: true }] }] };
  const results = playwrightFileResults(report, "packages/app/e2e/browser", [
    "packages/app/e2e/browser/queue-controls.spec.ts",
    "packages/app/e2e/browser/skins.spec.ts",
  ]);
  assert.deepEqual([...results.values()], [false, true]);
});

test("a feature fails when any guard fails and is not-run when none ran", () => {
  const results = new Map([
    [queue.tests[0], true],
    [queue.e2e[0], false],
  ]);
  assert.deepEqual(
    featureVerdicts([queue, relay, docs], results).map((v) => [v.pr, v.status, v.failed]),
    [
      [58, "fail", [queue.e2e[0]]],
      [57, "not-run", []],
      [8, "untested", []],
    ],
  );
});

const FORK = "a".repeat(40);
const UPSTREAM = "b".repeat(40);

/** A blame of `lines`, where each entry is [owner, text] and owner "fork" means PR #57. */
function blameOf(lines) {
  const porcelain = lines
    .map(([owner, text], index) =>
      [
        `${owner === "fork" ? FORK : UPSTREAM} ${index + 1} ${index + 1} 1`,
        "author x",
        `\t${text}`,
      ].join("\n"),
    )
    .join("\n");
  return parseBlameOwners(porcelain, (sha) => (sha === FORK ? 57 : null));
}

const serverFile = blameOf([
  ["up", "const WS_CLOSE_SERVER_SHUTDOWN = 1001;"],
  ["up", "const WS_PROTOCOL_VERSION = 1;"],
  ["fork", "// Let relay clients read the rejection before the close."],
  ["fork", "export const RELAY_HELLO_REJECTION_CLOSE_DELAY_MS = 1_000;"],
  ["up", "const WS_RUNTIME_METRICS_FLUSH_MS = 30_000;"],
  ["up", "const OWNER_SESSION_ADMISSION = {"],
  ["up", "};"],
  ["up", ""],
  ["up", "function a() {"],
  ["up", "  return 1;"],
  ["up", "}"],
  ["up", ""],
  ["up", "function b() {"],
  ["up", "  return 2;"],
  ["up", "}"],
]);

test("blame lines written by a fork PR are owned by it, upstream lines by nobody", () => {
  assert.deepEqual(serverFile.owners.slice(0, 5), [null, null, 57, 57, null]);
  assert.equal(serverFile.lines[3], "export const RELAY_HELLO_REJECTION_CLOSE_DELAY_MS = 1_000;");
});

test("an upstream hunk next to fork lines names the fork PR; one far away names nobody", () => {
  const near = parseHunks(
    ["@@ -6,3 +6,3 @@", " const OWNER_SESSION_ADMISSION = {", "-};", "+} as const;", " "].join(
      "\n",
    ),
  );
  const far = parseHunks(
    ["@@ -13,3 +13,3 @@", " function b() {", "-  return 2;", "+  return 3;", " }"].join("\n"),
  );
  assert.deepEqual([...forkOwnersAt(serverFile, near, 3)], [57]);
  assert.deepEqual([...forkOwnersAt(serverFile, far, 3)], []);
});

test("an upstream hunk spanning lines the fork inserted between is found through its unique lines", () => {
  // Upstream's old side has the two constants adjacent; on fork main the fork's lines sit between.
  const hunks = parseHunks(
    [
      "@@ -2,2 +2,3 @@",
      " const WS_PROTOCOL_VERSION = 1;",
      "-const WS_RUNTIME_METRICS_FLUSH_MS = 30_000;",
      "+// Flush once a minute.",
      "+const WS_RUNTIME_METRICS_FLUSH_MS = 60_000;",
    ].join("\n"),
  );
  assert.deepEqual([...forkOwnersAt(serverFile, hunks, 0)], [57]);
});

test("a block that is not in the file and has no unique line names every fork PR in the file", () => {
  // "}" appears twice and never twice in a row, so the block cannot be placed.
  assert.deepEqual([...forkOwnersAt(serverFile, [["}", "}"]], 0)], [57]);
  assert.deepEqual([...forkOwnersAt(serverFile, [[]], 0)], [57]);
});

test("conflict blocks are the ours side, in both merge and diff3 marker styles", () => {
  const text = [
    "a",
    "<<<<<<< HEAD",
    "ours 1",
    "=======",
    "theirs 1",
    ">>>>>>> upstream/main",
    "b",
    "<<<<<<< HEAD",
    "ours 2",
    "||||||| base",
    "base 2",
    "=======",
    "theirs 2",
    ">>>>>>> upstream/main",
  ].join("\n");
  assert.deepEqual(conflictBlocks(text), [["ours 1"], ["ours 2"]]);
});

test("name-status logs keep each change's status, both paths of a rename", () => {
  const commits = parseNameStatusLog(
    [
      "\0abc1234\tfix(queue): rework queue track",
      "M\tpackages/app/src/composer/daemon-queue.ts",
      "D\tpackages/app/src/composer/daemon-queue.test.ts",
      "",
      "\0def5678\trefactor: move relay code",
      "R100\tpackages/server/src/server/websocket-server.ts\tpackages/server/src/server/ws/server.ts",
    ].join("\n"),
  );
  assert.deepEqual(commits, [
    {
      sha: "abc1234",
      subject: "fix(queue): rework queue track",
      changes: [
        { status: "M", file: "packages/app/src/composer/daemon-queue.ts" },
        { status: "D", file: "packages/app/src/composer/daemon-queue.test.ts" },
      ],
    },
    {
      sha: "def5678",
      subject: "refactor: move relay code",
      changes: [
        { status: "R", file: "packages/server/src/server/websocket-server.ts" },
        { status: "R", file: "packages/server/src/server/ws/server.ts" },
      ],
    },
  ]);
});

test("the risk report groups touches by fork owner, most-touched first", () => {
  const report = riskReport([
    { sha: "abc", subject: "one", file: "a.ts", owners: new Set([58]) },
    { sha: "abc", subject: "one", file: "b.ts", owners: new Set([58, 57]) },
    { sha: "def", subject: "two", file: "a.ts", owners: new Set([58]) },
  ]);
  assert.deepEqual(report, [
    {
      owner: 58,
      commits: [
        { sha: "abc", subject: "one", files: ["a.ts", "b.ts"] },
        { sha: "def", subject: "two", files: ["a.ts"] },
      ],
    },
    { owner: 57, commits: [{ sha: "abc", subject: "one", files: ["b.ts"] }] },
  ]);
});

test("features load from one file per PR, ordered by PR number", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-features-"));
  try {
    mkdirSync(path.join(root, FEATURES_DIR), { recursive: true });
    for (const feature of [queue, docs, relay]) {
      writeFileSync(path.join(root, FEATURES_DIR, `${feature.pr}.json`), JSON.stringify(feature));
    }
    assert.deepEqual(
      loadFeatures(root).map((feature) => feature.pr),
      [8, 57, 58],
    );
    writeFileSync(path.join(root, FEATURES_DIR, "99.json"), JSON.stringify(relay));
    assert.throws(() => loadFeatures(root), /99\.json has "pr": 57/);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("a feature file with a missing or wrong test list is a named problem, not a crash", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-features-"));
  try {
    mkdirSync(path.join(root, FEATURES_DIR), { recursive: true });
    const write = (feature) =>
      writeFileSync(path.join(root, FEATURES_DIR, `${feature.pr}.json`), JSON.stringify(feature));
    write({ pr: 1, title: "no tests" });
    write({ pr: 2, title: "wrong e2e", tests: [], e2e: "a.spec.ts" });
    write({ pr: 3, title: "empty is valid", tests: [], untested: "docs only" });
    const features = loadFeatures(root);
    assert.deepEqual(validateFeatures(features, { exists: () => true, mergedPrs: [] }), [
      'scripts/fork-features/1.json: "tests" must be a list of test files.',
      'scripts/fork-features/2.json: "e2e" must be a list of test files.',
    ]);
    assert.deepEqual(
      featureVerdicts(features, new Map()).map((verdict) => verdict.status),
      ["not-run", "not-run", "untested"],
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("e2e workers follow free memory, less what the parallel steps may still claim", () => {
  assert.deepEqual(
    [5.9, 6, 8.9, 9, 20].map((gb) => pickE2eWorkers(gb)),
    [1, 2, 2, 3, 3],
  );
  assert.equal(pickE2eWorkers(14, 5), 3);
  assert.equal(pickE2eWorkers(13.9, 5), 2);
  assert.equal(pickE2eWorkers(11, 5), 2);
  assert.equal(pickE2eWorkers(10.9, 5), 1);
});

test("MemAvailable is read from /proc/meminfo text", () => {
  const meminfo = "MemTotal:       31457280 kB\nMemFree:  100 kB\nMemAvailable:   10485760 kB\n";
  assert.equal(memAvailableGb(meminfo), 10);
  assert.equal(memAvailableGb("MemTotal: 1 kB\n"), null);
});

const testsOf = (features) => features.flatMap((feature) => feature.tests);

test("rule: a fork PR whose test list is written wrong is named, and the check goes on", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-features-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, FEATURES_DIR), { recursive: true });
  const save = (feature) =>
    writeFileSync(path.join(root, FEATURES_DIR, `${feature.pr}.json`), JSON.stringify(feature));
  save(queue);
  const list = array(string({ minLength: 1 }), { maxLength: 3 });
  // Left out, a list as it should be, or whatever else JSON can hold.
  const field = oneof(constant(undefined), list, jsonValue(), array(jsonValue(), { maxLength: 3 }));
  assertProperty(
    property(field, field, boolean(), (tests, e2e, untested) => {
      save({ pr: 9, title: "new", tests, e2e, ...(untested && { untested: "docs only" }) });
      const isList = (value) =>
        Array.isArray(value) && value.every((file) => typeof file === "string");
      const named = [];
      if (!isList(tests)) named.push('scripts/fork-features/9.json: "tests" must be a list');
      if (e2e !== undefined && !isList(e2e)) {
        named.push('scripts/fork-features/9.json: "e2e" must be a list');
      }
      const listed = (tests?.length ?? 0) + (e2e?.length ?? 0);
      if (named.length === 0 && listed === 0 && !untested) named.push("#9 lists no tests");

      let runs;
      let errors;
      const check = () => {
        const features = loadFeatures(root);
        errors = validateFeatures(features, { exists: () => true, mergedPrs: [9, queue.pr] });
        runs = planTestRuns(testsOf(features));
      };
      assert.doesNotThrow(check);
      assert.deepEqual(
        errors.map((error, index) => error.slice(0, named[index]?.length)),
        named,
      );
      assert.equal(runs.flatMap((run) => run.files).includes(queue.tests[0]), true);
    }),
  );
});

test("rule: a list of routes an older app left behind never reaches the type check", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet", root]);
  const git = (...words) => execFileSync("git", ["-C", root, ...words]);
  const author = ["-c", "user.name=t", "-c", "user.email=t@t"];
  git(...author, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  mkdirSync(path.join(root, FEATURES_DIR), { recursive: true });
  const types = path.join(root, "packages/app/.expo/types");
  const seen = path.join(root, "seen");
  mkdirSync(path.join(root, "bin"));
  writeFileSync(
    path.join(root, "bin/npm"),
    `#!/bin/sh\n[ "$2" != typecheck ] || ls ${types} >${seen}\nexit 0\n`,
    { mode: 0o755 },
  );
  assertProperty(
    property(option(string(), { freq: 3 }), boolean(), (oldRoutes, wasOpened) => {
      rmSync(path.join(root, "packages"), { recursive: true, force: true });
      if (wasOpened || oldRoutes !== null) mkdirSync(types, { recursive: true });
      if (oldRoutes !== null) writeFileSync(path.join(types, "router.d.ts"), oldRoutes);
      const result = spawnSync("node", [checkScript, "--job", "static"], {
        cwd: root,
        encoding: "utf8",
        // HEAVY_HELD: this check does not queue behind the big jobs of the machine.
        env: {
          ...process.env,
          PATH: `${root}/bin:${process.env.PATH}`,
          TMPDIR: root,
          HEAVY_HELD: "1",
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(seen, "utf8"), "");
    }),
    { interruptAfterTimeLimit: 60_000, numRuns: 12 },
  );
});

test("our Android code is compiled when it changed, and only then", () => {
  const scroll = "packages/app/modules/paseo-scroll";
  const source = "src/main/java/sh/paseo/scroll/PaseoScrollView.java";
  assert.equal(touchesAndroidCode(["docs/a.md", `${scroll}/android/${source}`]), true);
  assert.equal(touchesAndroidCode(["packages/expo-two-way-audio/android/build.gradle"]), true);
  assert.equal(
    touchesAndroidCode([
      `${scroll}/ios/PaseoScrollViewComponentView.mm`,
      `${scroll}/android/src/androidTest/java/sh/paseo/scroll/SelectableTextTouchTest.kt`,
      "packages/app/src/android/build.ts",
      "docs/android/a.md",
    ]),
    false,
  );
});

test("each Android project is compiled under the name autolinking gives it", () => {
  const gradleFiles = [
    "packages/app/modules/paseo-scroll/android/build.gradle",
    "packages/expo-two-way-audio/android/build.gradle",
  ];
  const names = {
    "packages/app/modules/paseo-scroll": "paseo-scroll",
    "packages/expo-two-way-audio": "@getpaseo/expo-two-way-audio",
  };
  assert.deepEqual(
    androidCompileTasks(gradleFiles, (folder) => names[folder]),
    [
      ":paseo-scroll:compileReleaseJavaWithJavac",
      ":getpaseo-expo-two-way-audio:compileReleaseJavaWithJavac",
    ],
  );
});

test("a failed Android compile names the file, the line and the reason", () => {
  const log = [
    "> Task :paseo-scroll:compileReleaseKotlin FAILED",
    "w: file:///r/scroll/PaseoScrollPackage.kt:7:3 'x' is deprecated.",
    "e: file:///r/scroll/PaseoScrollPackage.kt:12:5 Unresolved reference 'nope'.",
    "/r/scroll/PaseoScrollView.java:30: warning: [removal] y",
    "/r/scroll/PaseoScrollView.java:36: error: illegal forward reference",
    "FAILURE: Build failed with an exception.",
  ].join("\n");
  assert.deepEqual(androidCompileErrors(log), [
    "PaseoScrollPackage.kt:12:5 Unresolved reference 'nope'.",
    "PaseoScrollView.java:36 illegal forward reference",
  ]);
});

test("an Android compile that failed before the compilers ran says what Gradle said", () => {
  const log =
    "FAILURE: Build failed with an exception.\n\n* What went wrong:\nA problem occurred evaluating project ':x'.\n> no libs\n";
  assert.deepEqual(androidCompileErrors(log), ["no libs"]);
});
