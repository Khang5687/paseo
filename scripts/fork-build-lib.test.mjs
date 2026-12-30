import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  ANDROID_MIN_FREE_GB,
  buildBeforePush,
  buildMessage,
  checkedSet,
  checksByTurn,
  checkoutProblem,
  dispatchFailureReason,
  githubCheckOutcome,
  hashInputs,
  MIN_FREE_GB,
  newUpstreamRelease,
  parseSyncBgArgs,
  pickManager,
  planBuilds,
  readyPrs,
  runsOfTree,
  syncBgMessage,
  syncBusyReason,
  syncManagerMessage,
  syncNotifyDecision,
  syncOutcome,
  timesInput,
} from "./fork-build-lib.mjs";
import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  option,
  property,
  record,
  stringMatching,
} from "./property-tests.mjs";

function repoWith(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-build-lib-"));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  execFileSync("git", ["add", "."], { cwd: root });
  return root;
}

test("a package stamp goes stale on an uncommitted edit or a new untracked source", (t) => {
  const root = repoWith({ ".gitignore": "dist/\n", "pkg/src/a.ts": "a", "pkg/package.json": "{}" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const built = hashInputs(root, ["pkg"]);

  writeFileSync(path.join(root, "pkg/src/a.ts"), "a2");
  const edited = hashInputs(root, ["pkg"]);
  assert.notEqual(edited, built);

  writeFileSync(path.join(root, "pkg/src/b.ts"), "b");
  assert.notEqual(hashInputs(root, ["pkg"]), edited);
});

test("a build refuses a checkout that is off main or has uncommitted changes", (t) => {
  const root = repoWith({ "a.txt": "a" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
  git("checkout", "--quiet", "-b", "feature");
  git("commit", "--quiet", "-m", "one");
  assert.match(checkoutProblem(root), /is on feature, not main/);

  git("checkout", "--quiet", "-b", "main");
  assert.equal(checkoutProblem(root), null);

  writeFileSync(path.join(root, "a.txt"), "edited");
  assert.match(
    checkoutProblem(root),
    /1 uncommitted change\(s\): M a\.txt.*editing the main checkout/,
  );
});

test("build outputs and files outside the inputs leave the stamp fresh", (t) => {
  const root = repoWith({ ".gitignore": "dist/\n", "pkg/src/a.ts": "a", "other/x.ts": "x" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const built = hashInputs(root, ["pkg"]);

  mkdirSync(path.join(root, "pkg/dist"));
  writeFileSync(path.join(root, "pkg/dist/a.js"), "compiled");
  writeFileSync(path.join(root, "other/x.ts"), "x2");
  assert.equal(hashInputs(root, ["pkg"]), built);
});

test("a deleted tracked source and a changed Node version both go stale", (t) => {
  const root = repoWith({ "pkg/a.ts": "a", "pkg/b.ts": "b" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const built = hashInputs(root, ["pkg"], ["node v24.1.0"]);

  assert.notEqual(hashInputs(root, ["pkg"], ["node v24.2.0"]), built);
  rmSync(path.join(root, "pkg/b.ts"));
  assert.notEqual(hashInputs(root, ["pkg"], ["node v24.1.0"]), built);
});

test("builds stop below the disk floor", () => {
  assert.ok(planBuilds({ freeGb: MIN_FREE_GB - 0.1, android: true }).stop);
  assert.equal(planBuilds({ freeGb: MIN_FREE_GB, android: false }).android, "skip");
});

test("the APK runs beside the desktop build only when the disk holds both", () => {
  const both = MIN_FREE_GB + ANDROID_MIN_FREE_GB;
  assert.equal(planBuilds({ freeGb: both, android: true }).android, "parallel");
  assert.equal(planBuilds({ freeGb: both - 0.1, android: true }).android, "after-desktop");
  assert.equal(planBuilds({ freeGb: MIN_FREE_GB, android: true }).android, "after-desktop");
});

test("a green build says so; skipped PRs and failed checks name the PRs and the way on", () => {
  const base = { exitCode: 0, summary: "# Fork build\n- ok", notifyId: "abc", logDir: "/logs" };
  const green = buildMessage({
    ...base,
    prs: [1],
    result: { code: 0, merged: ["#1 t"], skipped: [] },
  });
  assert.match(green, /^Fork build finished: green/);
  assert.match(green, /# Fork build/);

  const partial = buildMessage({
    ...base,
    prs: [1, 2, 3],
    result: {
      code: 0,
      merged: ["#1 t"],
      skipped: ["#2 b: conflicts with main in a.ts", "#3 c: draft"],
    },
  });
  assert.match(partial, /#2, #3/);
  assert.match(partial, /--notify abc --pr 2 --pr 3\n/);

  const failed = buildMessage({
    ...base,
    exitCode: 1,
    prs: [1, 2],
    result: { code: 1, merged: ["#1 t"], skipped: [] },
  });
  assert.match(failed, /FAILED \(exit 1\)/);
  assert.match(failed, /origin\/main/);
  assert.match(failed, /--notify abc --pr 1 --pr 2/);

  const crashed = buildMessage({ ...base, exitCode: 127, prs: [1], result: null });
  assert.match(crashed, /CRASHED \(exit 127\)/);

  const dry = buildMessage({
    ...base,
    prs: [1],
    result: { code: 0, dryRun: true, merged: [], skipped: ["#1 b: merged"] },
  });
  assert.match(dry, /DRY RUN finished/);
  assert.doesNotMatch(dry, /pushed main/);
});

test("fork-sync exit codes pick nobody, a skip, a message to the manager, or a crash", () => {
  assert.equal(syncOutcome(0).kind, "done");
  assert.equal(syncOutcome(3).kind, "skip");
  assert.equal(syncOutcome(1).kind, "notify");
  assert.equal(syncOutcome(2).kind, "notify");
  assert.equal(syncOutcome(137).kind, "crash");
  const input = {
    why: "w",
    reason: { kind: "weekly" },
    reportPath: "/r.md",
    checkout: "/c",
    worktree: "/c-sync",
  };
  assert.match(syncManagerMessage({ ...input, code: 2 }), /fork-sync\.mjs --apply` from \/c/);
  assert.match(syncManagerMessage({ ...input, code: 1 }), /commits on top of it/);
  assert.match(syncManagerMessage({ ...input, code: 2 }), /^This is the weekly upstream sync/);
  assert.match(
    syncManagerMessage({ ...input, code: 2, reason: { kind: "release", tag: "v0.23.0" } }),
    /^Upstream released v0\.23\.0, so this comes before the weekly sync/,
  );
});

// 03:00 Asia/Bangkok (UTC+7) is 20:00 UTC the day before.
const mondayRun = new Date("2026-12-20T20:00:00Z"); // Mon 21 Dec, 03:00 Bangkok
const thursdayRun = new Date("2026-12-23T20:00:00Z"); // Thu 24 Dec, 03:00 Bangkok

test("a failed sync messages the manager only on the Sunday-night run in Bangkok time", () => {
  const monday = syncNotifyDecision({ code: 2, told: "", now: mondayRun, newRelease: null });
  assert.equal(monday.send, true);
  assert.deepEqual(monday.reason, { kind: "weekly" });
  const thursday = syncNotifyDecision({ code: 1, told: "", now: thursdayRun, newRelease: null });
  assert.equal(thursday.send, false);
  assert.match(thursday.note, /waiting for the weekly sync on Sunday night/);
  // Sunday 23:00 UTC is already Monday 06:00 in Bangkok; Monday 18:00 UTC is Tuesday there.
  assert.equal(
    syncNotifyDecision({ code: 2, told: "", now: new Date("2026-12-20T23:00:00Z") }).send,
    true,
  );
  assert.equal(
    syncNotifyDecision({ code: 2, told: "", now: new Date("2026-12-21T18:00:00Z") }).send,
    false,
  );
});

test("a new stable upstream release messages the manager on any night", () => {
  const decision = syncNotifyDecision({
    code: 2,
    told: "",
    now: thursdayRun,
    newRelease: "v0.23.0",
  });
  assert.equal(decision.send, true);
  assert.deepEqual(decision.reason, { kind: "release", tag: "v0.23.0" });
});

test("the manager hears about one outcome once, weekly or release", () => {
  for (const newRelease of [null, "v0.23.0"]) {
    const again = syncNotifyDecision({ code: 2, told: "2", now: mondayRun, newRelease });
    assert.equal(again.send, false);
    assert.match(again.note, /already knows/);
  }
  assert.equal(syncNotifyDecision({ code: 1, told: "2", now: mondayRun }).send, true);
});

test("a new upstream release is the newest stable tag above main's version; nightly, beta, rc never count", () => {
  const lsRemote = [
    "aaa1\trefs/tags/v0.9.2",
    "bbb1\trefs/tags/v0.9.2^{}",
    "ccc1\trefs/tags/v0.10.0",
    "ddd1\trefs/tags/v0.10.0^{}",
    "eee1\trefs/tags/v0.10.1-nightly.3",
    "fff1\trefs/tags/v0.11.0-beta.1",
    "abc1\trefs/tags/v0.11.0-rc.2",
    "",
  ].join("\n");
  assert.equal(newUpstreamRelease({ lsRemote, mainVersion: "0.9.2" }), "v0.10.0");
  assert.equal(newUpstreamRelease({ lsRemote, mainVersion: "0.10.0" }), null);
  assert.equal(newUpstreamRelease({ lsRemote, mainVersion: "0.10.0-beta.2" }), "v0.10.0");
  assert.equal(
    newUpstreamRelease({
      lsRemote: "eee1\trefs/tags/v0.21.7-nightly.20261219\n0aa1\trefs/tags/v1.0.0-beta.1\n",
      mainVersion: "0.21.6",
    }),
    null,
  );
});

test("fork-sync-bg needs --notify and passes every other argument to fork-sync", () => {
  assert.deepEqual(parseSyncBgArgs(["--apply", "--notify", "abc", "--resume"]), {
    notifyId: "abc",
    workerDir: undefined,
    syncArgs: ["--apply", "--resume"],
  });
  assert.deepEqual(parseSyncBgArgs(["--worker", "/w", "--notify", "abc"]), {
    notifyId: "abc",
    workerDir: "/w",
    syncArgs: [],
  });
  assert.match(parseSyncBgArgs(["--apply"]).error, /--notify <agent-id> is required/);
  assert.match(parseSyncBgArgs(["--notify", "--apply"]).error, /--notify needs a value/);
  assert.match(parseSyncBgArgs(["--notify"]).error, /--notify needs a value/);
});

test("fork-sync-bg refuses while a sync holds the lock or a sync unit is active, not for a stale lock", () => {
  const none = { lockHolder: null, holderAlive: false, units: "" };
  assert.equal(syncBusyReason(none), null);
  assert.equal(syncBusyReason({ ...none, lockHolder: 42, holderAlive: false }), null);
  assert.match(syncBusyReason({ ...none, lockHolder: 42, holderAlive: true }), /pid 42/);
  const unit = "paseo-fork-sync.service loaded active running";
  assert.match(syncBusyReason({ ...none, units: `${unit}\n` }), /paseo-fork-sync\.service/);
});

test("the background sync message names the exit code, its meaning, the next step, report and log", () => {
  const base = {
    reportPath: "/home/k/.paseo-fork-sync/last-report.md",
    logPath: "/logs/stderr.log",
    checkout: "/c",
    worktree: "/c-sync",
  };
  const message = (code, syncArgs) => syncBgMessage({ ...base, code, syncArgs });
  for (const code of [0, 1, 2, 3, 137]) {
    const text = message(code, ["--apply"]);
    assert.match(text, new RegExp(`exit ${code}`));
    assert.match(text, /Report: \/home\/k\/\.paseo-fork-sync\/last-report\.md/);
    assert.match(text, /Log: \/logs\/stderr\.log/);
    assert.match(text, /Command: node scripts\/fork-sync\.mjs --apply$/m);
  }
  assert.match(message(0, ["--apply"]), /green.*\n.*origin now has the merge/);
  assert.match(message(0, []), /fork main was not changed/);
  assert.match(message(1, ["--apply", "--resume"]), /checks failed.*\n.*commits on top of it/);
  assert.match(message(2, ["--apply"]), /conflicts are left in \/c-sync/);
  assert.match(message(2, ["--apply-if-green"]), /merge was aborted/);
  assert.match(message(3, ["--apply"]), /another fork-sync is running.*start it again/);
  assert.match(message(137, []), /CRASHED \(exit 137\)/);
});

test("the nightly reaches an idle manager the daemon lists as closed, never an archived one", () => {
  const idle = { id: "idle", status: "closed", archivedAt: null };
  const archived = { id: "old", status: "idle", archivedAt: "2026-12-01T00:00:00.000Z" };
  assert.equal(pickManager([idle]), "idle");
  assert.equal(pickManager([archived, idle]), "idle");
  assert.equal(pickManager([archived]), null);
  assert.equal(pickManager([]), null);
});

test("a dispatch GitHub refuses or cannot reach names its reason, and every reason falls back", () => {
  assert.match(
    dispatchFailureReason(
      "HTTP 422: Actions has been disabled for this repository. (https://api.github.com/repos/o/r/actions/workflows/1/dispatches)",
    ),
    /Actions is turned off/,
  );
  assert.match(
    dispatchFailureReason("could not find any workflows named fork-check.yml"),
    /fork-check\.yml is not on origin main yet/,
  );
  assert.match(
    dispatchFailureReason("HTTP 404: Not Found", "fork-ios-ipa.yml"),
    /fork-ios-ipa\.yml is not on origin main yet/,
  );
  assert.match(
    dispatchFailureReason(
      "HTTP 404: Not Found (https://api.github.com/repos/o/r/actions/workflows/fork-check.yml)",
    ),
    /not on origin main yet/,
  );
  assert.match(
    dispatchFailureReason(
      'Post "https://api.github.com/x": dial tcp: lookup api.github.com: no such host',
    ),
    /GitHub is unreachable/,
  );
  assert.match(
    dispatchFailureReason("fatal: unable to access 'https://github.com/o/r.git/'"),
    /unreachable/,
  );
  assert.match(
    dispatchFailureReason("HTTP 401: Bad credentials"),
    /gh could not start it \(HTTP 401/,
  );
});

const queueFeature = {
  pr: 58,
  title: "keep images on queued messages",
  tests: ["packages/app/src/composer/daemon-queue.test.ts"],
  e2e: [
    "packages/app/e2e/browser/queue-controls.spec.ts",
    "packages/app/e2e/browser/skins.spec.ts",
  ],
};
const jobOf = (name, conclusion = "success") => ({ name, conclusion, url: `https://gh/${name}` });

test("a green run passes; the report names the run and every job", () => {
  const outcome = githubCheckOutcome({
    runUrl: "https://gh/run/1",
    head: "abc1234 Merge #58",
    jobs: [jobOf("fast"), jobOf("e2e 1/8"), jobOf("e2e 2/8")],
    results: [
      { files: { [queueFeature.tests[0]]: true }, static: [{ name: "lint", ok: true }] },
      { files: { [queueFeature.e2e[0]]: true } },
      { files: { [queueFeature.e2e[1]]: true } },
    ],
    features: [queueFeature],
  });
  assert.equal(outcome.ok, true);
  assert.match(outcome.report, /Fork check: PASS \(GitHub Actions\)/);
  assert.match(outcome.report, /1 of 1 features pass/);
  assert.match(outcome.report, /Run: https:\/\/gh\/run\/1/);
});

test("a spec that failed in one shard names the fork PR that lists it", () => {
  const outcome = githubCheckOutcome({
    runUrl: "https://gh/run/2",
    head: "abc1234 Merge #58",
    jobs: [jobOf("fast"), jobOf("e2e 1/8"), jobOf("e2e 2/8", "failure")],
    results: [
      { files: { [queueFeature.tests[0]]: true } },
      { files: { [queueFeature.e2e[0]]: true } },
      { files: { [queueFeature.e2e[1]]: false, "packages/app/e2e/browser/orphan.spec.ts": false } },
    ],
    features: [queueFeature],
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.report, /FAIL #58 keep images on queued messages: .*skins\.spec\.ts/);
  assert.match(outcome.report, /e2e 2\/8 FAILURE \(https:\/\/gh\/e2e 2\/8\)/);
  assert.match(outcome.report, /Failed files no fork PR lists: .*orphan\.spec\.ts/);
});

test("a failed or cancelled job fails the check even when no result file came back", () => {
  for (const conclusion of ["failure", "cancelled", "timed_out", "skipped", null]) {
    const outcome = githubCheckOutcome({
      runUrl: "u",
      head: "h",
      jobs: [jobOf("fast"), jobOf("e2e 3/8", conclusion)],
      results: [{ files: { [queueFeature.tests[0]]: true } }],
      features: [queueFeature],
    });
    assert.equal(outcome.ok, false, String(conclusion));
  }
  assert.equal(
    githubCheckOutcome({ runUrl: "u", head: "h", jobs: [], results: [], features: [] }).ok,
    false,
  );
});

test("a listed file that no job reports fails the check even when every job is green", () => {
  const outcome = githubCheckOutcome({
    runUrl: "u",
    head: "h",
    jobs: [jobOf("unit 1/1"), jobOf("e2e 1/1")],
    results: [
      { files: { [queueFeature.tests[0]]: true } },
      { files: { [queueFeature.e2e[0]]: true } },
    ],
    features: [queueFeature],
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.report, /in no job's results: .*skins\.spec\.ts/);
});

test("a changed tree is never taken for one that passed; the same tree in a new commit is", (t) => {
  const root = repoWith({ "a.txt": "a", "b.txt": "b" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  const tree = () => git("rev-parse", "HEAD^{tree}");
  git("commit", "--quiet", "-m", "one");
  const now = Date.parse("2026-12-23T12:00:00Z");
  const passed = {
    status: "completed",
    conclusion: "success",
    event: "workflow_dispatch",
    headBranch: "main",
    createdAt: "2026-12-23T11:00:00Z",
    displayTitle: `Fork check pr-1-x tree ${tree()}`,
    url: "https://gh/run/1",
  };
  git("commit", "--quiet", "--allow-empty", "-m", "same files, new commit");
  assert.equal(runsOfTree([passed], tree(), now).passed, passed);

  for (const change of [{ "a.txt": "a2" }, { "c.txt": "new file" }]) {
    for (const [file, content] of Object.entries(change)) {
      writeFileSync(path.join(root, file), content);
    }
    git("add", "-A");
    git("commit", "--quiet", "-m", "changed");
    assert.equal(runsOfTree([passed], tree(), now).passed, null);
  }
  git("rm", "--quiet", "b.txt");
  git("commit", "--quiet", "-m", "deleted");
  assert.equal(runsOfTree([passed], tree(), now).passed, null);
});

test("only a passed, recent run of main's workflow that names the tree proves it", () => {
  const tree = "c".repeat(40);
  const now = Date.parse("2026-12-23T12:00:00Z");
  const passed = {
    status: "completed",
    conclusion: "success",
    event: "workflow_dispatch",
    headBranch: "main",
    createdAt: "2026-12-23T11:00:00Z",
    displayTitle: `Fork check pr-1-x tree ${tree}`,
  };
  assert.equal(runsOfTree([passed], tree, now).passed, passed);
  for (const wrong of [
    { conclusion: "failure" },
    { status: "in_progress", conclusion: "" },
    { event: "push" },
    { headBranch: "feat/other-workflow-file" },
    { createdAt: "2026-12-10T11:00:00Z" },
    { displayTitle: "Fork check pr-1-x" },
  ]) {
    const { passed: proof } = runsOfTree([{ ...passed, ...wrong }], tree, now);
    assert.equal(proof, null, JSON.stringify(wrong));
  }
  assert.equal(runsOfTree([passed], "", now).passed, null);
});

test("a check of the tree that still runs is found, so it is joined and not started twice", () => {
  const tree = "d".repeat(40);
  const now = Date.parse("2026-12-23T12:00:00Z");
  const run = (status, conclusion, id) => ({
    databaseId: id,
    status,
    conclusion,
    event: "workflow_dispatch",
    headBranch: "main",
    createdAt: "2026-12-23T11:55:00Z",
    displayTitle: `Fork check ahead-x tree ${tree}`,
  });
  const cancelled = run("completed", "cancelled", 1);
  const failed = run("completed", "failure", 2);
  const queued = run("queued", "", 3);
  assert.deepEqual(runsOfTree([cancelled, failed, queued], tree, now), {
    passed: null,
    going: queued,
    failed,
  });
  assert.equal(runsOfTree([cancelled], tree, now).failed, null);
});

test("only ready entries under Open are in the next build", () => {
  const withStatus = (pr, status) =>
    `### #${pr} feat/x\n\n- status: ${status}\n- note: status: ready\n\n`;
  const handoff = `# Handoff\n\n## Open\n\n${withStatus(12, "ready")}${withStatus(7, "ready")}${withStatus(9, "wip")}${withStatus(8, "blocked: ready soon")}## Merged\n\n${withStatus(3, "ready")}`;
  assert.deepEqual(readyPrs(handoff), [7, 12]);
});

const entry = (pr, lines) =>
  `### #${pr} feat/x-${pr}\n\n${lines.map((line) => `- ${line}`).join("\n")}\n`;
const handoffOf = (...entries) => `# Handoff\n\n## Open\n\n${entries.join("\n")}\n## Merged\n`;

test("ready PRs come after the ones they are stacked on or say they follow", () => {
  const text = handoffOf(
    entry(9, ["status: ready", "stacked on: none", "note: merge after #12, both edit CLAUDE.md"]),
    entry(12, ["status: ready", "stacked on: #15"]),
    entry(15, ["status: ready"]),
  );
  assert.deepEqual(readyPrs(text), [15, 12, 9]);
});

test("a PR stacked on one that is not ready waits; one that only follows it does not", () => {
  const text = handoffOf(
    entry(3, ["status: wip"]),
    entry(4, ["status: ready", "stacked on: #3 (needs its RPC)"]),
    entry(5, ["status: ready", "stacked on: #2", "note: merge after #3"]),
  );
  // #2 has no entry: it is on main already.
  assert.deepEqual(readyPrs(text), [5]);
});

test("a circle in the notes still lists both PRs once", () => {
  const text = handoffOf(
    entry(3, ["status: ready", "note: merge after #4"]),
    entry(4, ["status: ready", "note: merge after #3"]),
  );
  assert.deepEqual(readyPrs(text).toSorted(), [3, 4]);
});

test("a --checked build takes the checked PRs only while main and the ready list still hold them", () => {
  const ready = (pr) => `### #${pr} feat/x\n\n- status: ready\n\n`;
  const handoff = `## Open\n\n${ready(12)}${ready(7)}${ready(9)}## Merged\n`;
  const passed = { base: "aaa", prs: [7, 12], runUrl: "u" };
  assert.deepEqual(checkedSet({ passed, base: "aaa", handoff }), {
    prs: [7, 12],
    runUrl: "u",
    waiting: [9],
  });
  assert.match(checkedSet({ passed, base: "bbb", handoff }).problem, /main moved/);
  assert.match(checkedSet({ passed: null, base: "aaa", handoff }).problem, /no merge/);
  const blocked = `## Open\n\n${ready(7)}## Merged\n`;
  assert.match(checkedSet({ passed, base: "aaa", handoff: blocked }).problem, /#12/);
});

test("a build holds the check ahead until its PRs are merged, and its app builds do not", () => {
  const units =
    "paseo-fork-build-1.service active bash fork-build-bg.mjs --notify a --pr 20 --pr 23\n" +
    "paseo-fork-build-2-99.service active fork-remote-daemon-host.sh build";
  assert.equal(buildBeforePush(units, new Map([[23, {}]])), true);
  assert.equal(buildBeforePush(units, new Map([[2, {}]])), false);
  assert.equal(buildBeforePush("", new Map([[23, {}]])), false);
});

test("only a fork build's own check that still runs holds the others back", () => {
  const run = (title, status) => ({ displayTitle: `Fork check ${title}`, status });
  const build = run("2026-12-22T201942Z tree abc", "queued");
  const others = [run("ahead-2026-12-22T201942Z", "in_progress"), run("pr-427-1", "in_progress")];
  assert.equal(checksByTurn([...others, build]).build, build);
  const ended = run("2026-12-22T201942Z tree abc", "completed");
  assert.equal(checksByTurn([...others, ended]).build, null);
  const joined = { ...others[0], databaseId: 7 };
  assert.equal(checksByTurn([joined], 7).build, joined);
  assert.equal(checksByTurn([joined], 8).build, null);
});

test("the times input keeps the longest files and stays under GitHub's limit", () => {
  const seconds = Object.fromEntries(
    Array.from({ length: 2_000 }, (_, index) => [
      `packages/app/src/some/file-${index}.test.ts`,
      index,
    ]),
  );
  const input = timesInput(seconds);
  assert.ok(input.length < 65_000);
  const kept = JSON.parse(input);
  assert.equal(kept["packages/app/src/some/file-1999.test.ts"], 1999);
  assert.equal(kept["packages/app/src/some/file-0.test.ts"], undefined);
  assert.equal(timesInput({}), "{}");
});

test("a failed typecheck from the fast job is reported and fails the check", () => {
  const outcome = githubCheckOutcome({
    runUrl: "u",
    head: "h",
    jobs: [jobOf("fast")],
    results: [
      {
        files: {},
        static: [
          { name: "typecheck", ok: false },
          { name: "lint", ok: true },
        ],
      },
    ],
    features: [],
  });
  assert.equal(outcome.ok, false);
  assert.match(outcome.report, /typecheck FAILED/);
});

/** Real programs take their time, so a property stops here also when asked for more runs. */
const WITH_PROGRAMS = { interruptAfterTimeLimit: 60_000 };

test("rule: a sync that needs help tells the Paseo manager, however long it sits idle, and starts nobody", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-sync-nightly-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, "paseo");
  const home = path.join(root, "home");
  const upstream = path.join(root, "upstream");
  const git = (...args) => {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];
    execFileSync("git", ["-C", checkout, ...identity, ...args], { stdio: "pipe" });
  };
  mkdirSync(path.join(checkout, "scripts"), { recursive: true });
  mkdirSync(home);
  for (const name of ["fork-sync-nightly.mjs", "fork-build-lib.mjs", "fork-lib.mjs"]) {
    copyFileSync(path.join(import.meta.dirname, name), path.join(checkout, "scripts", name));
  }
  writeFileSync(path.join(checkout, "package.json"), '{"version":"0.1.0"}');
  git("init", "--quiet", "--initial-branch=main");
  git("add", ".");
  git("commit", "--quiet", "-m", "main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  execFileSync("git", ["clone", "--quiet", "--bare", checkout, upstream], { stdio: "pipe" });
  // A release this fork lacks is told on any day of the week.
  execFileSync("git", ["-C", upstream, "tag", "v9.9.9"]);
  git("remote", "add", "upstream", upstream);
  const cli = path.join(root, "paseo-cli");
  const calls = path.join(root, "calls");
  writeFileSync(
    cli,
    `#!/bin/sh\nif [ "$1" = ls ]; then cat ${root}/agents.json; else echo "$1 $2" >>${calls}; fi\n`,
    {
      mode: 0o755,
    },
  );

  const chat = record({
    status: constantFrom("running", "idle", "closed", "error", "initializing"),
    archivedAt: constantFrom(null, "2026-12-01T00:00:00Z"),
  });
  assertProperty(
    property(array(chat, { maxLength: 4 }), constantFrom(1, 2), (chats, exit) => {
      const agents = chats.map((one, index) => ({ id: `agent-${index}`, ...one }));
      writeFileSync(path.join(root, "agents.json"), JSON.stringify(agents));
      writeFileSync(calls, "");
      rmSync(path.join(home, ".paseo-fork-sync"), { recursive: true, force: true });
      mkdirSync(path.join(home, ".paseo-fork-sync"));

      const nightly = path.join(checkout, "scripts/fork-sync-nightly.mjs");
      const result = spawnSync("node", [nightly, "--assume-exit", String(exit)], {
        cwd: checkout,
        encoding: "utf8",
        env: { ...process.env, HOME: home, PASEO_CLI: cli },
      });

      const manager = agents.find(({ archivedAt }) => archivedAt === null);
      const output = result.stdout + result.stderr;
      assert.equal(readFileSync(calls, "utf8"), manager ? `send ${manager.id}\n` : "", output);
      // Told once, or tried again the next night.
      const told = path.join(home, ".paseo-fork-sync/last-notified");
      assert.equal(existsSync(told), manager !== undefined, output);
    }),
    { ...WITH_PROGRAMS, numRuns: 25 },
  );
});

test("rule: a build in the background gets the settings it was given, and nothing else of the shell", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-build-bg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet", root]);
  mkdirSync(path.join(root, "bin"));
  const started = path.join(root, "started");
  writeFileSync(
    path.join(root, "bin/systemd-run"),
    `#!/bin/bash\nfor arg; do [[ $arg == -- ]] && break; printf '%s\\0' "$arg"; done >${started}\n`,
    { mode: 0o755 },
  );
  writeFileSync(path.join(root, "bin/systemctl"), "#!/bin/sh\n", { mode: 0o755 });
  const value = option(stringMatching(/^[\w./: =-]{1,20}$/));
  const given = record({
    PASEO_HOME: value,
    PASEO_HOST: value,
    PASEO_LISTEN: value,
    E2E_WORKERS: option(integer({ min: 1, max: 16 }).map(String)),
  });
  // Any of these would tie the build to the shell or the chat that asked for it.
  const ofTheShell = record({
    SSH_CONNECTION: value,
    SSH_TTY: value,
    PASEO_AGENT_ID: value,
    NODE_OPTIONS: option(constantFrom("--no-warnings")),
  });
  const set = (values) => Object.entries(values).filter(([, text]) => text !== null);
  assertProperty(
    property(given, ofTheShell, (settings, shell) => {
      const script = path.join(import.meta.dirname, "fork-build-bg.mjs");
      const result = spawnSync("node", [script, "--notify", "me", "--pr", "1", "--dry-run"], {
        cwd: root,
        encoding: "utf8",
        env: {
          HOME: root,
          PATH: `${root}/bin:${process.env.PATH}`,
          ...Object.fromEntries([...set(settings), ...set(shell)]),
        },
      });
      assert.equal(result.status, 0, result.stderr);
      const passedOn = readFileSync(started, "utf8")
        .split("\0")
        .filter((arg) => arg.startsWith("--setenv="))
        .map((arg) => arg.slice("--setenv=".length));
      const wanted = set(settings).map(([name, text]) => `${name}=${text}`);
      assert.deepEqual(passedOn.sort(), ["SHELL=/bin/bash", ...wanted].sort());
    }),
    { ...WITH_PROGRAMS, numRuns: 25 },
  );
});
