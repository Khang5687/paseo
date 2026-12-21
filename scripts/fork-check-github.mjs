// Fork-only (Khang5687/paseo); never upstreamed.
// Runs the fork check on GitHub Actions for fork-build.mjs (CLAUDE.md "Build it" step 2): pushes the
// merged commit to a throwaway branch, dispatches .github/workflows/fork-check.yml, waits for it,
// and reads the per-job results. Anything that stops the check from running at all (Actions off,
// workflow not on main yet, GitHub unreachable, run never appearing, wait too long) returns
// `fallback` with a reason, and the caller runs the local fork-check instead. A check that ran and
// failed is a failure, never a fallback.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  dispatchFailureReason,
  githubCheckOutcome,
  GITHUB_CHECK_WORKFLOW,
} from "./fork-build-lib.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    ok: result.status === 0,
    out: result.stdout ?? "",
    err: `${result.stderr ?? ""}${result.error ? String(result.error.message) : ""}`,
  };
}

/**
 * Starts the check. Returns `{ kind: "fallback", reason }` or `{ kind: "started", handle }`.
 * The handle's `cleanup()` deletes the throwaway branch and cancels an unfinished run; it is
 * synchronous and idempotent so the caller can run it from a process exit handler.
 */
export async function startGithubCheck({ root, repo, sha, stamp, log, findAttempts = 24 }) {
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
    "main",
    "-f",
    `sha=${sha}`,
    "-f",
    `build=${stamp}`,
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
  waitMs = 5_000,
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
 * Waits for the run, then reads it. Returns `{ kind: "done", ok, report, runUrl }` or
 * `{ kind: "fallback", reason }` when GitHub stopped answering or the run outlived `timeoutMin`
 * (it is cancelled). Always cleans up the branch.
 */
export async function waitGithubCheck(
  handle,
  { features, logDir, head, pollMs = 30_000, timeoutMin = 60, maxPollFailures = 10 },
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
    const outcome = githubCheckOutcome({
      runUrl: view.url ?? handle.runUrl,
      head,
      jobs,
      results: readResults(downloadDir),
      features,
    });
    return { kind: "done", ...outcome, runUrl: view.url ?? handle.runUrl };
  } finally {
    handle.cleanup();
  }
}
