#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Runs the fork check on GitHub Actions: pushes the commit to a throwaway branch, dispatches
// .github/workflows/fork-check.yml, waits for it, and reads the per-job results. fork-build.mjs
// calls it for the merged commit of a build (CLAUDE.md "Build it" step 2). By hand it checks PRs
// before a build does:
//
//   node scripts/fork-check-github.mjs --pr 58            fork main with #58 merged into it
//   node scripts/fork-check-github.mjs --pr 58 --pr 61    both, in this order
//   node scripts/fork-check-github.mjs --full             every test of fork main, also those no
//                                                         fork PR lists, but the browser specs one
//                                                         does list; --pr adds PRs to it
//   ... --force            check even when this exact tree already passed
//   ... --workflow-ref b   take the workflow file from branch b instead of main (to try a change to
//                          it); such a run never counts as proof for a build
//
// A tree that already passed is not checked again, and a check of it that is still going is joined.
// When whoever started that one stops it, this starts its own. A fork build's own check goes first:
// it stops these, which start again by themselves after it.
// A full run waits until no other check runs, and stops for any that starts.
// fork-check-ahead.mjs keeps the merge the next build will make checked before anyone asks. Exit
// codes: 0 passed, 1 a test of this tree failed, 2 the PRs conflict, 3 GitHub did not check it.
//
// Anything that stops the check from running at all (Actions off, workflow not on main yet, GitHub
// unreachable, run never appearing, wait too long) returns `fallback` with a reason, and fork-build
// runs the local fork-check instead. A check that ran and failed is a failure, never a fallback.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  checksByTurn,
  dispatchFailureReason,
  githubCheckOutcome,
  GITHUB_CHECK_WORKFLOW,
  runsOfTree,
  timesInput,
} from "./fork-build-lib.mjs";
import { FEATURES_DIR, loadFeatures } from "./fork-lib.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What each test file took in the last check, so the next one can split the files evenly.
const TIMES_FILE = path.join(os.homedir(), ".paseo-fork-build", "check-times.json");

// The check the last fork build waits for (null while it has not joined one) and the checks that
// builds stopped: `{ build, stopped }`, run ids. Every one of them runs on this machine.
const WAY_FILE = path.join(os.homedir(), ".paseo-fork-build", "check-way.json");

export function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    ok: result.status === 0,
    out: result.stdout ?? "",
    err: `${result.stderr ?? ""}${result.error ? String(result.error.message) : ""}`,
    signal: result.signal,
  };
}

/**
 * `gh` that waits while the account's hourly request limit is used up. Its reset time is a guess
 * (GitHub counts more than one limit and reports one), so it asks again until it gets an answer.
 */
export function patientGh({ log, runGh = gh, pause = sleep, now = Date.now }) {
  return async (args) => {
    for (;;) {
      const result = await runGh(args);
      if (result.ok || !/rate limit/i.test(result.err)) return result;
      const limit = await runGh(["api", "rate_limit", "--jq", ".resources.core"]);
      const { remaining = 1, reset = 0 } = limit.ok ? JSON.parse(limit.out) : {};
      const untilReset = remaining === 0 ? reset * 1000 - now() : 0;
      const waitMs = Math.max(60_000, untilReset + 5_000);
      log(`GitHub's request limit is used up; asking again in ${Math.ceil(waitMs / 60_000)} min`);
      await pause(waitMs);
    }
  };
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

const readTimes = () => readJson(TIMES_FILE);

/** What the last build left for the checks that wait: see WAY_FILE. */
function readWay(wayFile) {
  const { build = null, stopped = [] } = readJson(wayFile);
  return { build, stopped };
}

/** The newest runs of the check, or null when GitHub does not answer. */
async function listRuns({ repo, limit, filters = [], runGh = gh, log }) {
  const result = await runGh([
    "run",
    "list",
    "--repo",
    repo,
    "--workflow",
    GITHUB_CHECK_WORKFLOW,
    ...filters,
    "--limit",
    String(limit),
    "--json",
    "conclusion,createdAt,databaseId,displayTitle,event,headBranch,status,url",
  ]);
  if (result.ok) return JSON.parse(result.out);
  log(`could not look for an earlier check: ${result.err.trim().split("\n")[0]}`);
  return null;
}

/**
 * The runs that checked this exact tree (see runsOfTree); none when GitHub does not answer, since
 * running the check is always right.
 */
export async function findTreeRuns({
  repo,
  tree,
  log,
  workflowRef = "main",
  runGh = gh,
  now = Date.now(),
}) {
  const filters = ["--branch", workflowRef, "--event", "workflow_dispatch"];
  const runs = await listRuns({ repo, limit: 200, filters, runGh, log });
  return runsOfTree(runs ?? [], tree, now, workflowRef);
}

/**
 * Stops the checks that can wait, all but `keep`, so a build's check gets the 20 machines. `keep` is
 * the run the build joins: from here on it goes first too, though its title is that of a check that
 * can wait. A check that is not a build's stops `onlyFull` runs.
 */
export async function makeWay({
  repo,
  keep = null,
  onlyFull = false,
  log,
  runGh = gh,
  wayFile = WAY_FILE,
}) {
  const runs = await listRuns({ repo, limit: 40, runGh, log });
  const { canWait, full } = checksByTurn(runs ?? []);
  const inTheWay = (onlyFull ? full : canWait).filter((run) => run.databaseId !== keep);
  if (onlyFull && inTheWay.length === 0) return;
  // Written first: a check that sees itself stopped reads here who did it.
  const ids = inTheWay.map((run) => run.databaseId);
  const before = readWay(wayFile);
  const stopped = [...before.stopped, ...ids].slice(-200);
  const build = onlyFull ? before.build : keep;
  mkdirSync(path.dirname(wayFile), { recursive: true });
  writeFileSync(wayFile, `${JSON.stringify({ build, stopped })}\n`);
  for (const run of inTheWay) {
    log(
      `stopping ${run.displayTitle.split(" tree ")[0]}, so ${onlyFull ? "this" : "the build's"} check goes first`,
    );
    await runGh(["run", "cancel", String(run.databaseId), "--repo", repo]);
  }
}

/**
 * Waits until no fork build waits for a check, its own or one it joined. A `full` run waits for every
 * other check.
 */
async function letBuildPass({ repo, full, log, runGh, pause, wayFile }) {
  let waited = false;
  let refusals = 0;
  for (;;) {
    const runs = await listRuns({ repo, limit: 40, log, runGh });
    if (runs === null && (refusals += 1) < 10) {
      await pause(30_000);
      continue;
    }
    const { build, others } = checksByTurn(runs ?? [], readWay(wayFile).build);
    const first = full ? (others[0] ?? null) : build;
    if (first === null) return;
    if (!waited) {
      const whose = full ? "another check" : "a fork build's check";
      log(`waiting behind ${whose} (not yours, leave it; yours starts after it): ${first.url}`);
    }
    waited = true;
    await pause(60_000);
  }
}

/** The answer that needs no new run: this tree passed, or is being checked. Null when there is none. */
async function earlierRun({ repo, tree, first, log, workflowRef, runGh, runGit, wayFile }) {
  const { passed, going } = await findTreeRuns({ repo, tree, log, workflowRef, runGh });
  if (passed) return { kind: "proven", runUrl: passed.url };
  if (first) await makeWay({ repo, keep: going?.databaseId, log, runGh, wayFile });
  if (going) {
    log(`these exact files are being checked already (not your run, leave it): ${going.url}`);
    const handle = { repo, runId: going.databaseId, runUrl: going.url, finished: false, log };
    // Whoever started it owns its branch and may still want its result. But stopped, it leaves the
    // branch to the build that joined; when it was not, one of the two finds the branch gone.
    handle.cleanup = () => {
      if (first && handle.finished) runGit(deleteBranch(branchOf(stampOf(going))));
    };
    return { kind: "started", joined: true, handle };
  }
  return null;
}

const branchOf = (stamp) => `fork-check/${stamp}`;
const stampOf = (run) => run.displayTitle.replace(/^Fork check /, "").split(" tree ")[0];
const deleteBranch = (branch) => ["push", "--quiet", "origin", "--delete", branch];

/**
 * Starts the check. Returns `{ kind: "proven", runUrl }` when this exact tree already passed,
 * `{ kind: "fallback", reason }` or `{ kind: "started", handle }`; a check of this tree that is still
 * going is joined, not started twice. A pass covers every file but not the history, so on "proven"
 * the caller still runs `fork-check --job list`. `first` is for a fork build's own check: the checks
 * that can wait are stopped. `full` is no proof for a tree, so it names none.
 * The handle's `cleanup()` deletes the throwaway branch and cancels an unfinished run; it is
 * synchronous and idempotent so the caller can run it from a process exit handler. `onStart` gets
 * the handle before anything reaches GitHub, so a stop during the start leaves no run behind.
 */
export async function startGithubCheck({
  root,
  repo,
  sha,
  stamp,
  log,
  findAttempts = 60,
  force = false,
  first = false,
  full = false,
  wayFile = WAY_FILE,
  workflowRef = "main",
  onStart = () => {},
  runGh = gh,
  runGhNow,
  lookAgainMs,
  runGit = (args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }),
  pause = sleep,
}) {
  const tree = runGit(["rev-parse", `${sha}^{tree}`]).stdout.trim();
  if (!force && !full) {
    const seams = { runGh, runGit, wayFile };
    const earlier = await earlierRun({ repo, tree, first, log, workflowRef, ...seams });
    if (earlier !== null) return earlier;
  }
  if (!full && !first) await makeWay({ repo, onlyFull: true, log, runGh, wayFile });

  const branch = branchOf(stamp);
  const seams = { wayFile, runGit, runGhNow, lookAgainMs };
  const handle = newHandle({ repo, sha, stamp, branch, log, ...seams });
  onStart(handle);

  const push = runGit(["push", "--quiet", "origin", `${sha}:refs/heads/${branch}`]);
  if (push.status !== 0) {
    // GitHub may have taken the branch of a push that a stop ended.
    handle.cleaned = !push.signal;
    return {
      kind: "fallback",
      reason: `push of ${branch} failed: ${dispatchFailureReason(push.stderr)}`,
    };
  }
  const dispatchedAt = Date.now();
  // Set before the call: a stop ends the call too, and GitHub may have taken it by then.
  handle.dispatched = true;
  // The workflow file comes from main (as fork-release-windows.yml does) and checks out `sha`, so a
  // change to the workflow takes effect once it is on main, not on the build that merges it.
  const dispatch = await runGh([
    "workflow",
    "run",
    GITHUB_CHECK_WORKFLOW,
    "--repo",
    repo,
    "--ref",
    workflowRef,
    "-f",
    `sha=${sha}`,
    "-f",
    `build=${stamp}`,
    "-f",
    ...(full ? ["full=true"] : [`tree=${tree}`]),
    "-f",
    `times=${timesInput(readTimes())}`,
  ]);
  if (!dispatch.ok) {
    // A stop ends the call before this process hears of it, and GitHub may have taken it.
    handle.dispatched = Boolean(dispatch.signal);
    handle.cleanup();
    return { kind: "fallback", reason: dispatchFailureReason(dispatch.err) };
  }
  log(`dispatched ${GITHUB_CHECK_WORKFLOW} for ${stamp} on ${branch}`);

  const found = await findCheckRun({
    repo,
    stamp,
    dispatchedAt,
    attempts: findAttempts,
    log,
    runGh,
    pause,
  });
  if (found === null) {
    handle.dispatched = false;
    handle.cleanup();
    return { kind: "fallback", reason: `the run for ${stamp} never appeared in ${repo} Actions` };
  }
  handle.runId = found.databaseId;
  handle.runUrl = found.url;
  log(`your run: ${handle.runUrl}`);
  return { kind: "started", handle };
}

function newHandle({ wayFile, runGit, runGhNow = gh, lookAgainMs = 3_000, ...check }) {
  const { repo, stamp, branch, log } = check;
  const handle = { ...check, runId: null, runUrl: null, finished: false };
  handle.dispatched = false;
  handle.cleaned = false;
  handle.cleanup = () => {
    if (handle.cleaned) return;
    handle.cleaned = true;
    if (handle.dispatched && !handle.finished) {
      const runId = handle.runId ?? runIdNow({ repo, stamp, log, runGhNow, lookAgainMs });
      if (runId !== null && readWay(wayFile).build === runId) {
        log(`run ${runId} goes on: a fork build has joined it`);
        return;
      }
      if (runId !== null) runGhNow(["run", "cancel", String(runId), "--repo", repo]);
    }
    const git = runGit(deleteBranch(branch));
    if (git.status !== 0) log(`could not delete ${branch}: ${git.stderr.trim()}`);
  };
  return handle;
}

/**
 * The id of the run with this stamp, for a process that is ending: it blocks, and gives up long
 * before systemd's 90 seconds. GitHub lists a new run only after some seconds.
 */
function runIdNow({ repo, stamp, log, runGhNow, lookAgainMs }) {
  const which = ["--repo", repo, "--workflow", GITHUB_CHECK_WORKFLOW, "--limit", "20"];
  for (let look = 1; look <= 5; look += 1) {
    if (look > 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, lookAgainMs);
    const listed = runGhNow(["run", "list", ...which, "--json", "databaseId,displayTitle"]);
    const runs = listed.ok ? JSON.parse(listed.out) : [];
    const run = runs.find(({ displayTitle }) => displayTitle.includes(stamp));
    if (run) return run.databaseId;
  }
  log(`stopped, but GitHub lists no run for ${stamp}: if one shows up, cancel it by hand`);
  return null;
}

/**
 * Finds the run the dispatch made: its title carries `stamp` (the workflow's `run-name`). Polls
 * `attempts` times for a run created since the dispatch, logging each failed list call. Before
 * giving up it looks once more by title alone, with no event or time filter, so a run GitHub did
 * make is never reported as missing. Returns the run (`databaseId`, `url`) or null.
 */
export async function findCheckRun({
  repo,
  stamp,
  dispatchedAt,
  attempts,
  log,
  runGh = gh,
  waitMs = 5_000,
  pause = sleep,
}) {
  const list = async (extraArgs, limit) => {
    const result = await runGh([
      "run",
      "list",
      "--repo",
      repo,
      "--workflow",
      GITHUB_CHECK_WORKFLOW,
      ...extraArgs,
      "--limit",
      String(limit),
      "--json",
      "databaseId,createdAt,displayTitle,url",
    ]);
    if (result.ok) return JSON.parse(result.out);
    log(`gh run list failed: ${result.err.trim().split("\n")[0] || "no error output"}`);
    return [];
  };
  const hasStamp = (run) => run.displayTitle.includes(stamp);

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await pause(waitMs);
    const found = (await list(["--event", "workflow_dispatch"], 10)).find(
      (run) => hasStamp(run) && Date.parse(run.createdAt) >= dispatchedAt - 60_000,
    );
    if (found) return found;
  }
  const late = (await list([], 30)).find(hasStamp);
  if (late) log(`found the run for ${stamp} only on the last lookup by title`);
  return late ?? null;
}

function readResults(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name, "results.json");
    if (!entry.isDirectory() || !existsSync(file)) continue;
    try {
      results.push(JSON.parse(readFileSync(file, "utf8")));
    } catch {}
  }
  return results;
}

/**
 * Half the old time, half the new: one runner can be twice as fast as the next, so a single check
 * says as much about the machine a file landed on as about the file.
 */
function saveTimes(results) {
  const measured = results.flatMap((result) => Object.entries(result.seconds ?? {}));
  if (measured.length === 0) return;
  const times = readTimes();
  for (const [file, spent] of measured) {
    times[file] = Math.round(((times[file] ?? spent) + spent) * 5) / 10;
  }
  mkdirSync(path.dirname(TIMES_FILE), { recursive: true });
  writeFileSync(TIMES_FILE, `${JSON.stringify(times)}\n`);
}

/** Fetches each job's `results-*`, in up to `attempts` tries; the folder of the last one. */
async function downloadResults(handle, { attempts, logDir, pollMs, pause, runGh }) {
  for (let attempt = 1; ; attempt += 1) {
    // Its own folder each time: gh stops at a file it already has.
    const dir = path.join(logDir, "github-check", String(attempt));
    mkdirSync(dir, { recursive: true });
    const target = ["--repo", handle.repo, "--dir", dir, "--pattern", "results-*"];
    const download = await runGh(["run", "download", String(handle.runId), ...target]);
    if (download.ok) return dir;
    handle.log(`could not download the results: ${download.err.trim()}`);
    if (attempt === attempts) return dir;
    await pause(pollMs);
  }
}

/**
 * Stops a full run when another check is going: one that looked for it just before it started, or one
 * somebody started by hand. Looks every two minutes. Returns whether it stopped the run.
 */
async function stopForOthers({ repo, runId, runUrl, log }, waitedMs, runGh) {
  if (waitedMs % 120_000 !== 90_000) return false;
  const runs = await listRuns({ repo, limit: 40, log, runGh });
  const { others } = checksByTurn(runs ?? []);
  if (others.length === 0) return false;
  log(`${others[0].url} started; stopping ${runUrl}`);
  return (await runGh(["run", "cancel", String(runId), "--repo", repo])).ok;
}

/**
 * Waits for the run, then reads it. Returns `{ kind: "done", ok, failedTest, cancelled, report,
 * runUrl }` or `{ kind: "fallback", reason }` when GitHub stopped answering or the run outlived
 * `timeoutMin` (it is cancelled). Always cleans up the branch. `giveWay` gets the
 * time waited at each look; once it says that it stopped the run, the result has `gaveWay`.
 *
 * One look is one request: the account has 5,000 an hour, and six agents may wait at once.
 */
export async function waitGithubCheck(
  handle,
  {
    features,
    logDir,
    head,
    full = false,
    giveWay = async () => false,
    pollMs = 30_000,
    timeoutMin = 60,
    maxPollFailures = 10,
    pause = sleep,
    runGh = patientGh({ log: handle.log, pause }),
  },
) {
  try {
    let failures = 0;
    /** Asks until GitHub answers; null after `maxPollFailures` refusals in a row. */
    const ask = async (args) => {
      for (;;) {
        const result = await runGh(args);
        if (result.ok) {
          failures = 0;
          return result.out;
        }
        if ((failures += 1) >= maxPollFailures) {
          handle.log(`GitHub stopped answering: ${result.err.trim().split("\n")[0]}`);
          return null;
        }
        await pause(pollMs);
      }
    };
    const run = String(handle.runId);
    const status = ["api", `repos/${handle.repo}/actions/runs/${run}`, "--jq", ".status"];
    let answer = null;
    let gaveWay = false;
    // Only the waits between two looks count, not a pause for the request limit.
    for (let waited = 0; waited <= timeoutMin * 60_000; waited += pollMs) {
      answer = await ask(status);
      if (answer === null || answer.trim() === "completed") break;
      gaveWay ||= await giveWay(waited);
      await pause(pollMs);
    }
    if (answer !== null && answer.trim() !== "completed") {
      return {
        kind: "fallback",
        reason: `the run did not finish within ${timeoutMin} minutes; it was cancelled`,
      };
    }
    const fields = ["--json", "status,conclusion,url,jobs"];
    const read =
      answer === null ? null : await ask(["run", "view", run, "--repo", handle.repo, ...fields]);
    if (read === null) {
      return { kind: "fallback", reason: "GitHub stopped answering while the run was going" };
    }
    const view = JSON.parse(read);
    handle.finished = true;
    const cancelled = view.conclusion === "cancelled";
    // A stopped run may have no results at all, and nobody reads them.
    const attempts = cancelled ? 1 : 5;
    const downloadDir = await downloadResults(handle, { attempts, logDir, pollMs, pause, runGh });
    const jobs = view.jobs.map((job) => ({
      name: job.name,
      conclusion: job.conclusion,
      url: job.url,
      failedStep: job.steps?.find((step) => step.conclusion === "failure")?.name,
    }));
    const results = readResults(downloadDir);
    saveTimes(results);
    const outcome = githubCheckOutcome({
      runUrl: view.url ?? handle.runUrl,
      head,
      jobs,
      results,
      features,
      full,
    });
    return { kind: "done", ...outcome, cancelled, gaveWay, runUrl: view.url ?? handle.runUrl };
  } finally {
    handle.cleanup();
  }
}

/** The feature files of a commit no checkout has; they say which PR a failed file belongs to. */
export function featuresOf({ root, sha, dir }) {
  const archive = path.join(dir, "features.tar");
  spawnSync("git", ["archive", "--output", archive, sha, FEATURES_DIR], { cwd: root });
  spawnSync("tar", ["-xf", archive, "-C", dir]);
  return loadFeatures(dir);
}

/**
 * Merges the PR heads into fork main one after the other, the way fork-build does, without touching
 * any checkout. Returns `{ sha }`, or `{ conflict }` naming the first PR that does not merge.
 */
export function practiceMerge({ root, base, prs }) {
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  let sha = base;
  for (const { pr, title, head, message = `Merge #${pr}: ${title}` } of prs) {
    const merge = git("merge-tree", "--write-tree", "--name-only", sha, head);
    if (merge.status !== 0) {
      return { conflict: `#${pr} does not merge: ${(merge.stdout || merge.stderr).trim()}` };
    }
    const commit = git("commit-tree", merge.stdout.trim(), "-p", sha, "-p", head, "-m", message);
    if (commit.status !== 0) throw new Error(`git commit-tree: ${commit.stderr.trim()}`);
    sha = commit.stdout.trim();
  }
  return { sha };
}

/**
 * The merge the next build will make: upstream first when it merges, then the PRs in order. What
 * does not merge is left out, as fork-build leaves it out. `prs` are `{ pr, title, head }`.
 */
export function planNextBuild({ root, base, upstream, prs }) {
  const isIn = (commit, sha) =>
    spawnSync("git", ["merge-base", "--is-ancestor", commit, sha], { cwd: root }).status === 0;
  const left = [];
  const included = [];
  let sha = base;
  if (!isIn(upstream, sha)) {
    const synced = practiceMerge({
      root,
      base,
      prs: [{ head: upstream, message: "Merge upstream/main into fork main" }],
    });
    if (synced.conflict === undefined) sha = synced.sha;
    else left.push("upstream");
  }
  for (const entry of prs) {
    // Its commits reached main through another PR; it stays open for its upstream PR.
    if (isIn(entry.head, base)) continue;
    const merged = practiceMerge({ root, base: sha, prs: [entry] });
    if (merged.conflict !== undefined) {
      left.push(`#${entry.pr}`);
      continue;
    }
    sha = merged.sha;
    included.push(entry.pr);
  }
  return { sha, included, left };
}

/**
 * Checks one commit on GitHub until there is an answer about its own files. `pickCommit` says which,
 * as `{ sha, head, features }`; each start asks it, since hours can pass before a run that made way
 * starts again. Returns `{ code, output }`: 0 passed, 1 a test failed, 3 not checked. A run that was stopped, or that broke before its
 * tests ended, says nothing about the files, so it is never a failure.
 */
export async function checkCommit({
  repo,
  prs,
  pickCommit,
  full = false,
  log,
  newLogDir,
  runGh = gh,
  pause = sleep,
  now = Date.now,
  wayFile = WAY_FILE,
  ...start
}) {
  const github = patientGh({ log, runGh, pause, now });
  const turn = { repo, full, log, runGh: github, pause, wayFile };
  await letBuildPass(turn);
  for (;;) {
    const { sha, head, features } = pickCommit();
    const time = new Date(now())
      .toISOString()
      .replace(/[:.]/g, "")
      .replace(/\d{3}Z$/, "Z");
    const started = await startGithubCheck({
      ...start,
      ...turn,
      sha,
      stamp: full ? `full-${time}` : `yield-pr-${prs.join("-")}-${time}`,
    });
    if (started.kind === "proven") {
      return { code: 0, output: `PASS: these exact files already passed in ${started.runUrl}\n` };
    }
    if (started.kind === "fallback") {
      return { code: 3, output: `Not checked: ${started.reason}\n` };
    }
    const result = await waitGithubCheck(started.handle, {
      features,
      logDir: newLogDir(),
      head,
      full,
      giveWay: full ? (waited) => stopForOthers(started.handle, waited, github) : undefined,
      runGh: github,
      pause,
    });
    if (result.kind === "fallback") return { code: 3, output: `Not checked: ${result.reason}\n` };
    if (!result.cancelled) {
      if (result.ok) return { code: 0, output: result.report };
      if (result.failedTest) return { code: 1, output: result.report };
      return {
        code: 3,
        output: `Not checked: the run broke, no test failed.\n${result.report}`,
      };
    }
    if (
      !result.gaveWay &&
      !started.joined &&
      !readWay(wayFile).stopped.includes(started.handle.runId)
    ) {
      return {
        code: 3,
        output: `Not checked: the run was stopped, by somebody or by its time limit.\n${result.report}`,
      };
    }
    log(`${result.runUrl} was stopped; starting our own`);
    // A build that stopped it starts its own a few seconds later, unless it joined one.
    await pause(30_000);
    await letBuildPass(turn);
  }
}

/**
 * The PRs to check as `{ pr, title, branch, head }`. The head comes from the branch: for some seconds
 * after a push, GitHub still gives a PR (and `refs/pull/<N>/head`) the commit before it.
 */
export async function readPrs({ repo, numbers, runGh, git }) {
  const prs = [];
  for (const pr of numbers) {
    const view = await runGh(["pr", "view", pr, "--repo", repo, "--json", "title,headRefName"]);
    if (!view.ok) throw new Error(`gh pr view ${pr}: ${view.err.trim()}`);
    const { title, headRefName: branch } = JSON.parse(view.out);
    const [head] = git("ls-remote", "origin", `refs/heads/${branch}`).split("\t");
    if (!head) throw new Error(`#${pr}: origin has no branch ${branch}`);
    prs.push({ pr, title, branch, head });
  }
  return prs;
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      pr: { type: "string", multiple: true, default: [] },
      force: { type: "boolean", default: false },
      full: { type: "boolean", default: false },
      "workflow-ref": { type: "string", default: "main" },
    },
  });
  if (args.pr.length === 0 && !args.full) {
    throw new Error("Name the PRs to check: --pr <N> [--pr <M>], or --full for every test of main");
  }
  const repo = "Khang5687/paseo";
  const log = (line) => process.stderr.write(`${line}\n`);
  const root = path.resolve(import.meta.dirname, "..");
  const git = (...gitArgs) => {
    const result = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")}: ${result.stderr.trim()}`);
    return result.stdout.trim();
  };

  const prs = await readPrs({ repo, numbers: args.pr, runGh: patientGh({ log }), git });
  const fetchMain = () =>
    git("fetch", "--quiet", "origin", "main", ...prs.map(({ branch }) => `refs/heads/${branch}`));
  fetchMain();
  const mergeOnMain = () => practiceMerge({ root, base: git("rev-parse", "origin/main"), prs });
  const merged = mergeOnMain();
  if (merged.conflict !== undefined) {
    process.stdout.write(`${merged.conflict}\n`);
    return 2;
  }

  const newLogDir = () => mkdtempSync(path.join(os.tmpdir(), "fork-check-github-"));
  let cleanup = () => {};
  process.on("exit", () => cleanup());
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

  const describe = (sha) => ({
    sha,
    head: git("log", "-1", "--format=%h %s", sha),
    features: featuresOf({ root, sha, dir: newLogDir() }),
  });
  const newestMain = () => {
    try {
      fetchMain();
    } catch (error) {
      log(`checking the main this machine knows: ${error.message}`);
    }
    const { sha, conflict } = mergeOnMain();
    if (conflict !== undefined) throw new Error(conflict);
    const commit = describe(sha);
    // A full run starts no listed spec, so a feature with nothing else has no say in it.
    const features = commit.features.flatMap(({ pr, title, tests, retired }) =>
      tests.length > 0 ? [{ pr, title, tests, retired }] : [],
    );
    return { ...commit, features };
  };
  const withPrs = args.full ? null : describe(merged.sha);
  const { code, output } = await checkCommit({
    root,
    repo,
    prs: args.pr,
    pickCommit: () => withPrs ?? newestMain(),
    full: args.full,
    log,
    newLogDir,
    onStart: (handle) => (cleanup = handle.cleanup),
    force: args.force,
    workflowRef: args["workflow-ref"],
  });
  process.stdout.write(output);
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
