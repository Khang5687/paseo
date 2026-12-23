#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Runs the fork check on GitHub Actions: pushes the commit to a throwaway branch, dispatches
// .github/workflows/fork-check.yml, waits for it, and reads the per-job results. fork-build.mjs
// calls it for the merged commit of a build (CLAUDE.md "Build it" step 2). By hand it checks PRs
// before a build does:
//
//   node scripts/fork-check-github.mjs --pr 58            fork main with #58 merged into it
//   node scripts/fork-check-github.mjs --pr 58 --pr 61    both, in this order
//   ... --force            check even when this exact tree already passed
//   ... --workflow-ref b   take the workflow file from branch b instead of main (to try a change to
//                          it); such a run never counts as proof for a build
//
// A tree that already passed is not checked again, and a check of it that is still going is joined.
// A fork build's own check goes first: it stops these, which start again by themselves after it.
// fork-check-ahead.mjs keeps the merge the next build will make checked before anyone asks. Exit
// codes: 0 passed, 1 failed, 2 the PRs conflict, 3 GitHub could not run it.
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

export function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    ok: result.status === 0,
    out: result.stdout ?? "",
    err: `${result.stderr ?? ""}${result.error ? String(result.error.message) : ""}`,
  };
}

function readTimes() {
  try {
    return JSON.parse(readFileSync(TIMES_FILE, "utf8"));
  } catch {
    return {};
  }
}

/** The newest runs of the check, or null when GitHub does not answer. */
function listRuns({ repo, limit, filters = [], runGh = gh, log }) {
  const result = runGh([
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
export function findTreeRuns({
  repo,
  tree,
  log,
  workflowRef = "main",
  runGh = gh,
  now = Date.now(),
}) {
  const filters = ["--branch", workflowRef, "--event", "workflow_dispatch"];
  const runs = listRuns({ repo, limit: 200, filters, runGh, log });
  return runsOfTree(runs ?? [], tree, now, workflowRef);
}

/** Stops the checks that can wait, all but `keep`, so a build's check gets the 20 machines. */
export function makeWay({ repo, keep, log, runGh = gh }) {
  for (const run of checksByTurn(listRuns({ repo, limit: 40, runGh, log }) ?? []).canWait) {
    if (run.databaseId === keep) continue;
    log(`stopping ${run.displayTitle.split(" tree ")[0]}, so the build's check goes first`);
    runGh(["run", "cancel", String(run.databaseId), "--repo", repo]);
  }
}

/** Waits until no fork build's check is going. Returns whether there was one. */
async function letBuildPass({ repo, log }) {
  let waited = false;
  for (;;) {
    const { build } = checksByTurn(listRuns({ repo, limit: 40, log }) ?? []);
    if (build === null) return waited;
    if (!waited) log(`a fork build's check goes first: ${build.url}`);
    waited = true;
    await sleep(20_000);
  }
}

/**
 * Starts the check. Returns `{ kind: "proven", runUrl }` when this exact tree already passed,
 * `{ kind: "fallback", reason }` or `{ kind: "started", handle }`; a check of this tree that is still
 * going is joined, not started twice. A pass covers every file but not the history, so on "proven"
 * the caller still runs `fork-check --job list`. `first` is for a fork build's own check: the checks
 * that can wait are stopped.
 * The handle's `cleanup()` deletes the throwaway branch and cancels an unfinished run; it is
 * synchronous and idempotent so the caller can run it from a process exit handler.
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
  workflowRef = "main",
}) {
  const tree = spawnSync("git", ["rev-parse", `${sha}^{tree}`], {
    cwd: root,
    encoding: "utf8",
  }).stdout.trim();
  if (!force) {
    const { passed, going } = findTreeRuns({ repo, tree, log, workflowRef });
    if (passed) return { kind: "proven", runUrl: passed.url };
    if (first) makeWay({ repo, keep: going?.databaseId, log });
    if (going) {
      log(`these exact files are being checked already: ${going.url}`);
      const joined = { repo, runId: going.databaseId, runUrl: going.url, finished: false, log };
      // Whoever started it owns its branch and may still want its result.
      return { kind: "started", handle: { ...joined, cleanup: () => {} } };
    }
  }

  const branch = `fork-check/${stamp}`;
  const handle = { repo, sha, stamp, branch, runId: null, runUrl: null, finished: false, log };
  let cleaned = false;
  handle.cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (handle.runId !== null && !handle.finished) {
      gh(["run", "cancel", String(handle.runId), "--repo", repo]);
    }
    const git = spawnSync("git", ["push", "--quiet", "origin", "--delete", branch], {
      cwd: root,
      encoding: "utf8",
    });
    if (git.status !== 0) log(`could not delete ${branch}: ${git.stderr.trim()}`);
  };

  const push = spawnSync("git", ["push", "--quiet", "origin", `${sha}:refs/heads/${branch}`], {
    cwd: root,
    encoding: "utf8",
  });
  if (push.status !== 0) {
    cleaned = true;
    return {
      kind: "fallback",
      reason: `push of ${branch} failed: ${dispatchFailureReason(push.stderr)}`,
    };
  }
  const dispatchedAt = Date.now();
  // The workflow file comes from main (as fork-release-windows.yml does) and checks out `sha`, so a
  // change to the workflow takes effect once it is on main, not on the build that merges it.
  const dispatch = gh([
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
    `tree=${tree}`,
    "-f",
    `times=${timesInput(readTimes())}`,
  ]);
  if (!dispatch.ok) {
    handle.cleanup();
    return { kind: "fallback", reason: dispatchFailureReason(dispatch.err) };
  }
  log(`dispatched ${GITHUB_CHECK_WORKFLOW} for ${stamp} on ${branch}`);

  const found = await findCheckRun({ repo, stamp, dispatchedAt, attempts: findAttempts, log });
  if (found) {
    handle.runId = found.databaseId;
    handle.runUrl = found.url;
  }
  if (handle.runId === null) {
    handle.cleanup();
    return { kind: "fallback", reason: `the run for ${stamp} never appeared in ${repo} Actions` };
  }
  log(`GitHub check run: ${handle.runUrl}`);
  return { kind: "started", handle };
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
  waitMs = 2_000,
}) {
  const list = (extraArgs, limit) => {
    const result = runGh([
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
    await sleep(waitMs);
    const found = list(["--event", "workflow_dispatch"], 10).find(
      (run) => hasStamp(run) && Date.parse(run.createdAt) >= dispatchedAt - 60_000,
    );
    if (found) return found;
  }
  const late = list([], 30).find(hasStamp);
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
  const times = readTimes();
  for (const [file, spent] of results.flatMap((result) => Object.entries(result.seconds ?? {}))) {
    times[file] = Math.round(((times[file] ?? spent) + spent) * 5) / 10;
  }
  mkdirSync(path.dirname(TIMES_FILE), { recursive: true });
  writeFileSync(TIMES_FILE, `${JSON.stringify(times)}\n`);
}

/**
 * Waits for the run, then reads it. Returns `{ kind: "done", ok, cancelled, report, runUrl }` or
 * `{ kind: "fallback", reason }` when GitHub stopped answering or the run outlived `timeoutMin`
 * (it is cancelled). Always cleans up the branch.
 */
export async function waitGithubCheck(
  handle,
  { features, logDir, head, pollMs = 10_000, timeoutMin = 60, maxPollFailures = 30 },
) {
  try {
    const deadline = Date.now() + timeoutMin * 60_000;
    let failures = 0;
    let view = null;
    while (Date.now() < deadline) {
      const result = gh([
        "run",
        "view",
        String(handle.runId),
        "--repo",
        handle.repo,
        "--json",
        "status,conclusion,url,jobs",
      ]);
      if (result.ok) {
        failures = 0;
        view = JSON.parse(result.out);
        if (view.status === "completed") break;
        view = null;
      } else if ((failures += 1) >= maxPollFailures) {
        return {
          kind: "fallback",
          reason: `GitHub stopped answering while the run was going (${result.err.trim().split("\n")[0]})`,
        };
      }
      await sleep(pollMs);
    }
    if (view === null) {
      return {
        kind: "fallback",
        reason: `the run did not finish within ${timeoutMin} minutes; it was cancelled`,
      };
    }
    handle.finished = true;
    const downloadDir = path.join(logDir, "github-check");
    mkdirSync(downloadDir, { recursive: true });
    const download = gh([
      "run",
      "download",
      String(handle.runId),
      "--repo",
      handle.repo,
      "--dir",
      downloadDir,
      "--pattern",
      "results-*",
    ]);
    if (!download.ok) handle.log(`could not download the results: ${download.err.trim()}`);
    const jobs = view.jobs.map((job) => ({
      name: job.name,
      conclusion: job.conclusion,
      url: job.url,
    }));
    const results = readResults(downloadDir);
    saveTimes(results);
    const outcome = githubCheckOutcome({
      runUrl: view.url ?? handle.runUrl,
      head,
      jobs,
      results,
      features,
    });
    const cancelled = view.conclusion === "cancelled";
    return { kind: "done", ...outcome, cancelled, runUrl: view.url ?? handle.runUrl };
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

async function main() {
  const { values: args } = parseArgs({
    options: {
      pr: { type: "string", multiple: true },
      force: { type: "boolean", default: false },
      "workflow-ref": { type: "string", default: "main" },
    },
  });
  if (args.pr === undefined) throw new Error("Name the PRs to check: --pr <N> [--pr <M>]");
  const repo = "Khang5687/paseo";
  const log = (line) => process.stderr.write(`${line}\n`);
  const root = path.resolve(import.meta.dirname, "..");
  const git = (...gitArgs) => {
    const result = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")}: ${result.stderr.trim()}`);
    return result.stdout.trim();
  };

  const prs = args.pr.map((pr) => {
    const view = gh(["pr", "view", pr, "--repo", repo, "--json", "title,headRefOid"]);
    if (!view.ok) throw new Error(`gh pr view ${pr}: ${view.err.trim()}`);
    const { title, headRefOid } = JSON.parse(view.out);
    return { pr, title, head: headRefOid };
  });
  git("fetch", "--quiet", "origin", "main", ...prs.map(({ pr }) => `refs/pull/${pr}/head`));
  const merged = practiceMerge({ root, base: git("rev-parse", "origin/main"), prs });
  if (merged.conflict !== undefined) {
    process.stdout.write(`${merged.conflict}\n`);
    return 2;
  }

  const tempDir = () => mkdtempSync(path.join(os.tmpdir(), "fork-check-github-"));
  const features = featuresOf({ root, sha: merged.sha, dir: tempDir() });
  const head = git("log", "-1", "--format=%h %s", merged.sha);
  let cleanup = () => {};
  process.on("exit", () => cleanup());
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

  let result;
  await letBuildPass({ repo, log });
  for (;;) {
    const time = new Date()
      .toISOString()
      .replace(/[:.]/g, "")
      .replace(/\d{3}Z$/, "Z");
    const started = await startGithubCheck({
      root,
      repo,
      sha: merged.sha,
      stamp: `yield-pr-${args.pr.join("-")}-${time}`,
      log,
      force: args.force,
      workflowRef: args["workflow-ref"],
    });
    if (started.kind === "proven") {
      process.stdout.write(`PASS: these exact files already passed in ${started.runUrl}\n`);
      return 0;
    }
    result = started;
    if (started.kind !== "started") break;
    cleanup = started.handle.cleanup;
    result = await waitGithubCheck(started.handle, { features, logDir: tempDir(), head });
    if (!result.cancelled) break;
    // The build that stopped this check starts its own a few seconds later.
    await sleep(30_000);
    if (!(await letBuildPass({ repo, log }))) break;
    log("starting again");
  }
  if (result.kind === "fallback") {
    process.stdout.write(`Not checked: ${result.reason}\n`);
    return 3;
  }
  process.stdout.write(result.report);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
