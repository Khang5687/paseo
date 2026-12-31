import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkCommit,
  findCheckRun,
  findTreeRuns,
  makeWay,
  planNextBuild,
  practiceMerge,
  readPrs,
  startGithubCheck,
} from "./fork-check-github.mjs";
import { checksByTurn } from "./fork-build-lib.mjs";
import { runUrl } from "./fork-ready-lib.mjs";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  option,
  record,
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

test("when GitHub does not answer, no earlier pass is assumed", async () => {
  const { runGh } = fakeGh([new Error("HTTP 502: Bad Gateway")]);
  const logs = [];
  const tree = "a".repeat(40);
  const known = await findTreeRuns({ repo: "o/r", tree, log: (line) => logs.push(line), runGh });
  assert.deepEqual(known, { passed: null, going: null, failed: null });
  assert.deepEqual(logs, ["could not look for an earlier check: HTTP 502: Bad Gateway"]);
});

test("a build's check stops only the checks that can wait, and never the one it joins", async (t) => {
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
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-check-github-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wayFile = path.join(dir, "way.json");
  await makeWay({ repo: "o/r", keep: 4, log: () => {}, runGh, wayFile });
  const cancelled = calls.filter((args) => args[1] === "cancel").map((args) => args[2]);
  assert.deepEqual(cancelled, ["1", "2"]);
  assert.deepEqual(JSON.parse(readFileSync(wayFile, "utf8")), { build: 4, stopped: [1, 2] });
});

test("a pull request's check stops a full run and nothing else, and the build keeps its place", async (t) => {
  const run = (databaseId, displayTitle) => ({
    databaseId,
    displayTitle: `Fork check ${displayTitle}`,
    status: "in_progress",
    url: "u",
  });
  const { runGh, calls } = fakeGh([
    [run(1, "ahead-1 tree abc"), run(2, "yield-pr-7-1 tree def"), run(3, "full-1")],
  ]);
  const lab = { ...run(4, ""), displayTitle: "App lab phonefarm" };
  const { others, full } = checksByTurn([run(1, "ahead-1 tree abc"), run(3, "full-1"), lab]);
  assert.deepEqual(
    [others, full].map((runs) => runs.map((one) => one.databaseId)),
    [[1], [3]],
  );
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-check-github-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wayFile = path.join(dir, "way.json");
  writeFileSync(wayFile, JSON.stringify({ build: 1, stopped: [9] }));
  await makeWay({ repo: "o/r", onlyFull: true, log: () => {}, runGh, wayFile });
  const cancelled = calls.filter((args) => args[1] === "cancel").map((args) => args[2]);
  assert.deepEqual(cancelled, ["3"]);
  assert.deepEqual(JSON.parse(readFileSync(wayFile, "utf8")), { build: 1, stopped: [9, 3] });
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

test("a check right after a push takes the pushed commit, though GitHub's PR still names the one before", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-check-pushed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const commit = (message) => {
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      message,
    );
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "fix/a");
  git("remote", "add", "origin", dir);
  const before = commit("before");
  const pushed = commit("pushed");
  const { runGh } = fakeGh([{ title: "A", headRefName: "fix/a", headRefOid: before }]);

  const prs = await readPrs({ repo: "o/r", numbers: ["58"], runGh, git });
  assert.deepEqual(prs, [{ pr: "58", title: "A", branch: "fix/a", head: pushed }]);

  const gone = fakeGh([{ title: "B", headRefName: "fix/b" }]);
  await assert.rejects(
    readPrs({ repo: "o/r", numbers: ["59"], runGh: gone.runGh, git }),
    /#59: origin has no branch fix\/b/,
  );
});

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

const minute = 60_000;
const treeUnderTest = "a".repeat(40);

/**
 * GitHub as a check sees it, on a clock of its own. `fates` says how each run of our files ends, in
 * the order they start; `ahead` is one the build host started before we came. A `stopped` run of ours
 * is stopped by a build, unless `byHand`. A build starts a check of its own or, when `joins`, waits
 * for one that was started ahead; `building` is whether one is going when we come. `refusals` are the minutes at which the
 * request limit is used up, for `limitMin` minutes; `resetKnown` is whether GitHub says until when.
 * At `strangerAt` minutes somebody starts a check that stops nobody. `hiccups` are the first answers that are a 502, `badDownloads` how many downloads are.
 */
function fakeGithub(
  t,
  {
    ahead,
    fates,
    byHand,
    joins,
    building,
    strangerAt = Infinity,
    refusals,
    limitMin,
    resetKnown,
    hiccups,
    badDownloads,
  },
) {
  const github = { nowMs: Date.now(), requests: 0, runs: [], logs: [] };
  const startMs = github.nowMs;
  const left = [...fates];
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-check-github-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wayFile = path.join(dir, "way.json");
  let buildsAt = Infinity;
  const add = (title, { fate, minutes, seconds = 0 }, startsInMs = 0) => {
    const id = github.runs.length + 1;
    const startedMs = github.nowMs + startsInMs;
    const url = `https://github.com/o/r/actions/runs/${id}`;
    const run = {
      id,
      title,
      fate,
      url,
      startedMs,
      endMs: startedMs + minutes * minute + seconds * 1000,
    };
    github.runs.push(run);
    if (fate === "stopped" && /yield-|full-/.test(title) && !byHand) {
      buildsAt = run.endMs;
      run.endMs = Infinity;
    }
    return run;
  };
  if (ahead) add(`Fork check ahead-1 tree ${treeUnderTest}`, ahead);
  /** "Build it": the checks that can wait are stopped, then the build waits for its own. */
  const build = async () => {
    const files = `tree ${"b".repeat(40)}`;
    const half = { fate: "passed", minutes: 30 };
    const joined = joins ? add(`Fork check ahead-2 ${files}`, half) : null;
    const runGh = (args) => {
      if (args[1] === "cancel") github.runs[Number(args[2]) - 1].endMs = github.nowMs;
      return { ok: true, out: JSON.stringify(listed()), err: "" };
    };
    await makeWay({ repo: "o/r", keep: joined?.id, log: () => {}, runGh, wayFile });
    if (!joined) add(`Fork check 2026-12-25T000000Z ${files}`, half, 20_000);
  };
  const pass = async (ms) => {
    const untilMs = github.nowMs + ms;
    if (buildsAt <= untilMs) {
      github.nowMs = Math.max(github.nowMs, buildsAt);
      buildsAt = Infinity;
      await build();
    }
    const strangerMs = startMs + strangerAt * minute;
    if (github.nowMs <= strangerMs && strangerMs < untilMs) {
      add("Fork check by-hand", { fate: "passed", minutes: 12 }, strangerMs - github.nowMs);
    }
    github.nowMs = untilMs;
  };
  const ended = (run) => github.nowMs >= run.endMs;
  const status = (run) => (ended(run) ? "completed" : "in_progress");
  const conclusionOf = { passed: "success", failed: "failure", broke: "failure" };
  const conclusion = (run) => (ended(run) ? (conclusionOf[run.fate] ?? "cancelled") : "");
  const listed = () =>
    github.runs
      .filter((run) => run.startedMs <= github.nowMs)
      .map((run) => ({
        databaseId: run.id,
        displayTitle: run.title,
        createdAt: new Date(run.startedMs).toISOString(),
        event: "workflow_dispatch",
        headBranch: "main",
        status: status(run),
        conclusion: conclusion(run),
        url: run.url,
      }))
      .reverse();
  const limitEnd = () => {
    const from = refusals
      .map((at) => startMs + at * minute)
      .findLast((atMs) => atMs <= github.nowMs);
    return from !== undefined && github.nowMs < from + limitMin * minute
      ? from + limitMin * minute
      : null;
  };
  const answers = {
    // What each command asks of the API, counted with GH_DEBUG=api on gh 2.45.
    "run list": [2, () => listed()],
    "workflow run": [
      2,
      (args) => {
        const value = (name) =>
          args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
        const title = `Fork check ${value("build")} tree ${value("tree")}`;
        add(title, left.shift() ?? { fate: "passed", minutes: 10 });
        github.runs.at(-1).sha = value("sha");
        return null;
      },
    ],
    "run view": [
      3,
      (_args, run) => ({
        status: status(run),
        conclusion: conclusion(run),
        url: run.url,
        jobs: [
          {
            name: "unit 1/1",
            conclusion: conclusion(run),
            url: `${run.url}/job/1`,
            steps: [
              { name: "Check out", conclusion: "success" },
              { name: "Build packages", conclusion: run.fate === "broke" ? "failure" : "success" },
            ],
          },
        ],
      }),
    ],
    "run download": [
      22,
      (args, run) => {
        const unit = path.join(args[args.indexOf("--dir") + 1], "results-unit");
        if (run.fate === "broke" || run.fate === "stopped") return null;
        mkdirSync(unit);
        const good = run.fate === "passed";
        // A test, the typecheck or the list of features: each is an answer about the files.
        const results = [
          { files: { "a.test.ts": good } },
          { files: { "a.test.ts": true }, static: [{ name: "typecheck", ok: good }] },
          { files: { "a.test.ts": true }, listErrors: good ? [] : ["#7 has no feature file"] },
        ];
        writeFileSync(path.join(unit, "results.json"), JSON.stringify(results[run.id % 3]));
        return null;
      },
    ],
    "run cancel": [
      2,
      (_args, run) => {
        if (!ended(run)) Object.assign(run, { endMs: github.nowMs, fate: "stopped" });
        return null;
      },
    ],
  };
  const waiting = [...hiccups];
  let downloadsToFail = badDownloads;
  github.runGh = (args) => {
    const failed = (err) => ({ ok: false, out: "", err });
    const answer = (out) => ({ ok: true, out, err: "" });
    const until = limitEnd();
    if (args[1] === "rate_limit") {
      const reset = Math.ceil((until ?? github.nowMs) / 1000);
      return answer(JSON.stringify({ remaining: resetKnown && until ? 0 : 4661, reset }));
    }
    const isApi = args[0] === "api";
    const [cost, say] = isApi ? [1] : answers[args.slice(0, 2).join(" ")];
    github.requests += cost;
    if (until !== null) {
      return failed("HTTP 403: API rate limit exceeded for user ID 1.");
    }
    const lost = args[1] === "download" ? downloadsToFail-- > 0 : waiting.shift();
    if (args[0] !== "workflow" && lost) {
      return failed("HTTP 502: Bad Gateway");
    }
    if (isApi) {
      const run = github.runs[Number(args[1].split("/").at(-1)) - 1];
      return answer(`${status(run)}\n`);
    }
    const said = say(args, github.runs[Number(args[2]) - 1]);
    return answer(said === null ? "" : JSON.stringify(said));
  };
  // Main gets a new commit every minute.
  github.mainAt = (ms) => String(Math.floor((ms - startMs) / minute)).padStart(40, "0");
  github.check = async ({ full = false } = {}) => {
    if (building) {
      await build();
      await pass(30_000);
    }
    return checkCommit({
      root: "/",
      repo: "o/r",
      prs: ["7"],
      pickCommit: () => ({
        sha: github.mainAt(github.nowMs),
        head: `${github.mainAt(github.nowMs)} main with #7`,
        features: [{ pr: 7, title: "seven", tests: ["a.test.ts"] }],
      }),
      full,
      log: (line) => github.logs.push(line),
      newLogDir: () => mkdtempSync(path.join(dir, "check-")),
      runGh: github.runGh,
      runGhNow: github.runGh,
      runGit: (args) => ({
        status: 0,
        stdout: args[0] === "rev-parse" ? `${treeUnderTest}\n` : "",
        stderr: "",
      }),
      pause: pass,
      now: () => github.nowMs,
      wayFile,
    });
  };
  github.minutes = () => (github.nowMs - startMs) / minute;
  return github;
}

const runThat = (...fates) =>
  record({
    fate: constantFrom(...fates),
    minutes: integer({ min: 1, max: 40 }),
    seconds: integer({ min: 0, max: 59 }),
  });
const calmGithub = {
  ahead: null,
  fates: [],
  byHand: false,
  joins: false,
  building: false,
  refusals: [],
  limitMin: 1,
  resetKnown: true,
  hiccups: [],
  badDownloads: 0,
};
const anyGithub = (...fates) =>
  record({
    ahead: option(runThat("stopped", ...fates)),
    fates: array(runThat("stopped", ...fates), { maxLength: 4 }),
    byHand: constant(false),
    joins: boolean(),
    building: boolean(),
    refusals: array(integer({ min: 0, max: 90 }), { maxLength: 2 }).map((at) =>
      at.toSorted((a, b) => a - b),
    ),
    limitMin: integer({ min: 1, max: 59 }),
    resetKnown: boolean(),
    hiccups: array(boolean(), { maxLength: 8 }),
    badDownloads: integer({ min: 0, max: 4 }),
  });

test("rule: whatever stops or refuses a check, it ends with what the tests of these files said", async (t) => {
  await assertProperty(
    asyncProperty(anyGithub("passed", "failed"), async (world) => {
      const github = fakeGithub(t, world);
      const { code, output } = await github.check();
      const ours = github.runs.filter((run) => run.title.endsWith(treeUnderTest));
      const answered = ours.findLast((run) => run.fate !== "stopped");
      assert.equal(code, answered.fate === "passed" ? 0 : 1, output);
      // The run the PR's comment and its handoff entry link to.
      assert.equal(runUrl([...github.logs, output].join("\n")), answered.url);
      const builds = github.runs.filter((run) => !run.title.endsWith(treeUnderTest));
      for (const run of ours.filter((one) => one.title.includes("yield-"))) {
        const beside = builds.find((b) => b.startedMs < run.endMs && run.startedMs < b.endMs);
        assert.equal(beside, undefined, "a check that can wait ran beside a build's");
      }
    }),
  );
});

test("the log says which run is the build's, to be left alone, and which is ours", async (t) => {
  const github = fakeGithub(t, { ...calmGithub, building: true });
  await github.check();
  const [builds, ours] = ["Fork check 2026-", "yield-"].map((title) =>
    github.runs.find((run) => run.title.includes(title)),
  );
  const line = (url) => github.logs.find((one) => one.endsWith(url));
  assert.match(line(builds.url), /a fork build's check \(not yours, leave it/);
  assert.match(line(ours.url), /^your run: /);
});

/** What a check asks of GitHub when it is stopped right after its start, before its run is found. */
async function stopEarly(t, { lists, build = null }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-way-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wayFile = path.join(dir, "way.json");
  writeFileSync(wayFile, JSON.stringify({ build }));
  const cancelled = [];
  const deleted = [];
  await startGithubCheck({
    root: "/",
    repo: "o/r",
    sha: "a",
    stamp,
    log: () => {},
    force: true,
    wayFile,
    findAttempts: 1,
    runGh: (args) =>
      // The stop ends the call that starts the run, which GitHub has taken already.
      args[0] === "workflow"
        ? { ok: false, out: "", err: "", signal: "SIGTERM" }
        : { ok: true, out: "[]", err: "", signal: null },
    pause: () => {},
    lookAgainMs: 1,
    runGhNow: (args) => {
      if (args[1] === "cancel") cancelled.push(Number(args[2]));
      return { ok: true, out: JSON.stringify(lists.shift() ?? []), err: "" };
    },
    runGit: (args) => {
      if (args.includes("--delete")) deleted.push(args.at(-1));
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  return { cancelled, deleted };
}

test("a check stopped before its run is known cancels that run, and no other", async (t) => {
  const { cancelled, deleted } = await stopEarly(t, {
    lists: [[olderRun], [ourRun, olderRun]],
  });
  assert.deepEqual(cancelled, [ourRun.databaseId]);
  assert.deepEqual(deleted, [`fork-check/${stamp}`]);
});

test("a stopped check leaves its run and branch to the fork build that has joined it", async (t) => {
  const { cancelled, deleted } = await stopEarly(t, {
    lists: [[ourRun]],
    build: ourRun.databaseId,
  });
  assert.deepEqual([cancelled, deleted], [[], []]);
});

test("a build deletes the branch of the run it joined, once that run has ended", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-way-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const joinedStamp = "yield-pr-7-2026-12-22T222938Z";
  const going = {
    ...ourRun,
    createdAt: new Date().toISOString(),
    displayTitle: `Fork check ${joinedStamp} tree ${treeUnderTest}`,
    event: "workflow_dispatch",
    headBranch: "main",
    status: "in_progress",
  };
  const join = async (first) => {
    const deleted = [];
    const { handle, joined } = await startGithubCheck({
      root: "/",
      repo: "o/r",
      sha: "a",
      stamp,
      log: () => {},
      first,
      wayFile: path.join(dir, "way.json"),
      runGh: () => ({ ok: true, out: JSON.stringify([going]), err: "" }),
      runGit: (args) => {
        if (args.includes("--delete")) deleted.push(args.at(-1));
        return { status: 0, stdout: `${treeUnderTest}\n`, stderr: "" };
      },
    });
    assert.ok(joined);
    handle.cleanup();
    assert.deepEqual(deleted, [], "the run still needs its branch");
    handle.finished = true;
    handle.cleanup();
    return deleted;
  };
  assert.deepEqual(await join(true), [`fork-check/${joinedStamp}`]);
  assert.deepEqual(await join(false), []);
});

test("rule: a full run is beside no other check, and ends with what its tests said", async (t) => {
  await assertProperty(
    asyncProperty(anyGithub("passed", "failed"), async (world) => {
      const github = fakeGithub(t, world);
      const { code, output } = await github.check({ full: true });
      const isFull = (run) => run.title.startsWith("Fork check full-");
      const own = github.runs.filter(isFull);
      assert.equal(code, own.at(-1).fate === "passed" ? 0 : 1, output);
      assert.match(output, /all 1 test files/);
      for (const run of own) {
        assert.doesNotMatch(run.title, new RegExp(treeUnderTest), "it would pass for a check");
        const beside = github.runs.find(
          (other) => !isFull(other) && other.startedMs < run.endMs && run.startedMs < other.endMs,
        );
        assert.equal(beside, undefined, "a full run held a machine another check wanted");
      }
    }),
  );
});

test("rule: a full run that another check did not see gives way within three minutes, and still ends", async (t) => {
  await assertProperty(
    asyncProperty(integer({ min: 0, max: 40 }), runThat("passed", "failed"), async (at, fate) => {
      const world = { ...calmGithub, fates: [{ ...fate, minutes: 40 }, fate], strangerAt: at };
      const github = fakeGithub(t, world);
      const { code, output } = await github.check({ full: true });
      const own = github.runs.filter((run) => run.title.startsWith("Fork check full-"));
      const stranger = github.runs.find((run) => run.title === "Fork check by-hand");
      for (const run of own) {
        const together =
          Math.min(run.endMs, stranger?.endMs ?? 0) -
          Math.max(run.startedMs, stranger?.startedMs ?? 0);
        assert.ok(together <= 3 * minute, `side by side for ${together / minute} min`);
        assert.equal(run.sha, github.mainAt(run.startedMs), "a run started again on an old commit");
      }
      assert.match(output, new RegExp(`Commit ${own.at(-1).sha} `), "it names another commit");
      assert.equal(code, own.at(-1).fate === "passed" ? 0 : 1, output);
    }),
  );
});

test("a full run downloads the grammars unless a file that only the download makes is there", () => {
  const workflow = readFileSync(
    path.join(import.meta.dirname, "../.github/workflows/fork-check.yml"),
    "utf8",
  );
  const [, sign] = workflow.match(/^ *grammars=(\S+)$/m);
  const git = (...args) =>
    execFileSync("git", args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  const fromRoot = path.join(git("rev-parse", "--show-toplevel"), sign);
  assert.equal(git("ls-files", fromRoot), "", "it is in git, so the download never runs");
  assert.equal(git("check-ignore", fromRoot), fromRoot);
});

test("rule: a pull request is called failed only when a test of its own files failed", async (t) => {
  const world = anyGithub("passed", "failed", "broke");
  await assertProperty(
    asyncProperty(world, boolean(), async (what, byHand) => {
      const github = fakeGithub(t, { ...what, byHand });
      const { code, output } = await github.check();
      const own = github.runs.filter((run) => run.title.includes("yield-"));
      if (byHand)
        assert.ok(
          own.slice(0, -1).every((run) => run.fate !== "stopped"),
          "again",
        );
      if (code === 3) {
        assert.match(output, /^Not checked: /);
        // The step says whether the change itself keeps the tests from starting.
        const last = github.runs.findLast((run) => run.title.endsWith(treeUnderTest));
        if (last.fate === "broke") assert.match(output, /at "Build packages"/);
        return;
      }
      const named = github.runs[Number(/runs\/(\d+)/.exec(output)[1]) - 1];
      assert.ok(named.title.endsWith(treeUnderTest));
      assert.equal(named.fate, code === 0 ? "passed" : "failed", output);
    }),
  );
});

test("rule: six agents that wait for a check use under half of the 5,000 requests an hour", async (t) => {
  const waits = record({
    ahead: option(runThat("stopped", "passed", "failed")),
    fates: array(runThat("stopped", "passed", "failed"), { maxLength: 3 }),
    joins: boolean(),
    building: boolean(),
  });
  await assertProperty(
    asyncProperty(waits, async (world) => {
      const github = fakeGithub(t, { ...calmGithub, ...world });
      await github.check();
      // What every check asks once, at its start and its end, is not a matter of how long it waits.
      const once = 40 * github.runs.filter((run) => run.title.endsWith(treeUnderTest)).length;
      const perHour = (github.requests - once) / (github.minutes() / 60);
      assert.ok(6 * perHour <= 2_500, `${github.requests} in ${github.minutes()} min`);
    }),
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
