import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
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

/** A fork whose main lacks two upstream commits; `ready` runs fork-ready there on a branch. */
function createFork(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), "fork-ready-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "paseo");
  const handoff = path.join(home, "HANDOFF.md");
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${path.join(home, "bin")}${path.delimiter}${process.env.PATH}`,
    PASEO_FORK_HANDOFF: handoff,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
  // Every command runs a second after the last, so a commit made again never gets the same id.
  let clock = 1_800_000_000;
  const run = (cwd, command, ...args) => {
    clock += 1;
    const now = { GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` };
    const result = spawnSync(command, args, { cwd, env: { ...env, ...now }, encoding: "utf8" });
    return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.trim() };
  };
  const git = (...args) => {
    const result = run(root, "git", ...args);
    assert.ok(result.ok, result.output);
    return result.output;
  };
  const commit = (file) => {
    writeFileSync(path.join(root, file), file);
    git("add", ".");
    git("commit", "-qm", file);
  };
  mkdirSync(root);
  mkdirSync(path.join(home, "bin"));
  // GitHub knows no PR of any branch: what is not refused gets as far as asking for one.
  writeFileSync(path.join(home, "bin/gh"), "#!/bin/sh\necho '[]'\n");
  chmodSync(path.join(home, "bin/gh"), 0o755);
  writeFileSync(handoff, "## Open\n\n## Merged\n");
  run(home, "git", "init", "-q", "--bare", "remote.git");
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", path.join(home, "remote.git"));
  commit("synced");
  git("branch", "synced");
  git("switch", "-qc", "upstream");
  commit("ahead-1");
  commit("ahead-2");
  git("update-ref", "refs/remotes/upstream/main", "HEAD");
  git("switch", "-q", "main");
  commit("fork-change");
  git("push", "-q", "origin", "main");
  const branch = (name, from) => {
    git("switch", "-q", "--no-track", "-c", name, from);
    commit(name.replace("/", "-"));
  };
  const ready = (...args) =>
    run(
      root,
      process.execPath,
      path.join(import.meta.dirname, "fork-ready.mjs"),
      "--draft",
      ...args,
    );
  return { root, handoff, git, commit, branch, ready };
}

test("a stopped check ends only once its run is cancelled, and tells nobody it failed", async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "fork-ready-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const inHome = (name) => path.join(home, name);
  const program = (name, lines) => {
    writeFileSync(inHome(name), `#!/bin/sh\n${lines}\n`);
    chmodSync(inHome(name), 0o755);
  };
  // The check, which needs a moment to cancel its run on GitHub.
  program(
    "node",
    `trap 'sleep 0.5; touch "${inHome("cancelled")}"; exit 130' TERM\ntouch "${inHome("checking")}"\nwhile :; do sleep 0.1; done`,
  );
  program("paseo", `echo "$1" >> "${inHome("paseo-calls")}"; echo '{}'`);
  writeFileSync(inHome("job.json"), JSON.stringify({ pr: 7, prs: [7], notify: "someone" }));
  const worker = spawn(
    process.execPath,
    [path.join(import.meta.dirname, "fork-ready.mjs"), "--worker", home],
    {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        HOME: home,
        PASEO_CLI: inHome("paseo"),
        PATH: `${home}${path.delimiter}${process.env.PATH}`,
      },
    },
  );
  const ended = once(worker, "exit");
  while (!existsSync(inHome("checking"))) await sleep(50);
  // As systemd does: everything at once, and again what is left when the first process ended.
  process.kill(-worker.pid, "SIGTERM");
  await ended;
  assert.ok(existsSync(inHome("cancelled")), "it ended before the run was cancelled");
  assert.ok(!existsSync(inHome("message.md")));
});

const PASSED_ON = /has no PR yet/;

/** Runs the printed git commands, as the agent would. The push is for a branch pushed before. */
function takeWayOut(git, output) {
  const commands = [...output.matchAll(/^ {4}git (.*?)(?: {2,}\(.*)?$/gm)].map((match) => match[1]);
  assert.ok(commands.length > 0, output);
  for (const command of commands) {
    const words = command.split(" ");
    if (words[0] === "push" && !git("ls-remote", "--heads", "origin", words.at(-1))) continue;
    git(...words);
  }
}

test("a branch with upstream commits main lacks is refused, unpushed, with a way out that works", (t) => {
  const { git, branch, ready } = createFork(t);
  branch("fix/too-new", "upstream");
  const { ok, output } = ready();
  assert.equal(ok, false);
  assert.match(output, /holds 2 upstream commit\(s\)/);
  assert.equal(git("ls-remote", "--heads", "origin", "fix/too-new"), "");
  assert.equal(git("log", "-1", "--format=%s"), "fix-too-new");

  takeWayOut(git, output);
  assert.equal(git("log", "--format=%s", "synced..HEAD"), "fix-too-new");
  assert.match(ready("--dry-run").output, PASSED_ON);
  assert.equal(git("log", "--format=%s", "upstream..fix/too-new-old"), "fix-too-new");
});

test("upstream merged into a branch by hand is refused, and work in the merge is named", (t) => {
  const { root, git, branch, ready } = createFork(t);
  branch("fix/merged", "synced");
  git("merge", "-q", "--no-commit", "--no-ff", "upstream/main");
  writeFileSync(path.join(root, "fix-merged"), "changed in the merge");
  git("commit", "-qam", "merge upstream");
  const merge = git("rev-parse", "--short", "HEAD");
  const { output } = ready();
  assert.match(output, /holds 2 upstream commit\(s\)/);
  assert.ok(output.includes(`Merge commits do not come along: ${merge}.`), output);
  assert.match(git("show", "--remerge-diff", merge), /\+changed in the merge/);
});

test("the way out of a branch that merged main holds its own commits only", (t) => {
  const { git, commit, branch, ready } = createFork(t);
  git("switch", "-q", "main");
  commit("fork-change-2");
  git("push", "-q", "origin", "main");
  branch("fix/new", "upstream");
  git("merge", "-q", "--no-edit", "origin/main");
  commit("mine-2");
  takeWayOut(git, ready().output);
  assert.equal(git("log", "--format=%s", "synced..HEAD"), "mine-2\nfix-new");
  assert.match(ready("--dry-run").output, PASSED_ON);
});

test("a branch from the synced base, from fork main, or with main merged in goes on", (t) => {
  const { git, branch, ready } = createFork(t);
  branch("fix/synced", "synced");
  assert.match(ready().output, PASSED_ON);
  git("merge", "-q", "--no-edit", "origin/main");
  assert.match(ready().output, PASSED_ON);
  branch("chore/fork", "origin/main");
  assert.match(ready().output, PASSED_ON);
});

test("the sync branch goes on: new upstream commits are what it brings", (t) => {
  const { git, branch, ready } = createFork(t);
  branch("fork-sync", "origin/main");
  git("merge", "-q", "--no-edit", "upstream/main");
  assert.match(ready().output, PASSED_ON);
});

test("a stacked branch does not answer for the branch below it, only for its own", (t) => {
  const { handoff, git, branch, ready } = createFork(t);
  const entry = (pr, name, on) => `### #${pr} ${name}\n\n- status: wip\n- stacked on: ${on}\n\n`;
  branch("fix/below", "upstream~1");
  git("push", "-q", "origin", "fix/below");
  branch("fix/above", "fix/below");
  writeFileSync(handoff, `## Open\n\n${entry(7, "fix/below", "none")}## Merged\n`);
  assert.match(ready().output, /holds 1 upstream commit\(s\)/);
  assert.match(ready("--stacked", "#7").output, PASSED_ON);
  writeFileSync(
    handoff,
    `## Open\n\n${entry(8, "fix/above", "#7")}${entry(7, "fix/below", "none")}## Merged\n`,
  );
  assert.match(ready().output, PASSED_ON);
  git("merge", "-q", "--no-edit", "upstream/main");
  const { output } = ready();
  assert.match(output, /holds 1 upstream commit\(s\)/);
  takeWayOut(git, output);
  assert.equal(git("log", "--format=%s", "fix/below..HEAD"), "fix-above");
  assert.match(ready().output, PASSED_ON);
});

test("a branch refused a second time, and one stacked on two, come out right too", (t) => {
  const { handoff, git, commit, branch, ready } = createFork(t);
  branch("fix/again", "upstream");
  takeWayOut(git, ready().output);
  git("merge", "-q", "--no-edit", "upstream/main");
  commit("later");
  takeWayOut(git, ready().output);
  assert.equal(git("log", "--format=%s", "synced..HEAD"), "later\nfix-again");
  assert.ok(git("branch", "--list", "fix/again-old-2"));

  for (const name of ["fix/one", "fix/two"]) {
    branch(name, "synced");
    git("push", "-q", "origin", name);
  }
  branch("fix/above", "fix/one");
  git("merge", "-q", "--no-edit", "fix/two", "upstream/main");
  commit("above-2");
  writeFileSync(
    handoff,
    "## Open\n\n### #8 fix/two\n\n- status: wip\n\n### #7 fix/one\n\n- status: wip\n\n## Merged\n",
  );
  takeWayOut(git, ready("--stacked", "#7, #8").output);
  assert.equal(
    git("log", "--no-merges", "--format=%s", "HEAD", "^fix/one", "^fix/two"),
    "above-2\nfix-above",
  );
  git("merge-base", "--is-ancestor", "fix/two", "HEAD");
});

test("a branch below that was never pushed is named", (t) => {
  const { handoff, branch, ready } = createFork(t);
  branch("fix/below", "synced");
  branch("fix/above", "fix/below");
  writeFileSync(handoff, "## Open\n\n### #7 fix/below\n\n- status: wip\n\n## Merged\n");
  assert.match(ready("--stacked", "#7").output, /stacked on #7[\s\S]*Push fix\/below first/);
});
