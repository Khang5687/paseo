// Fork-only (Khang5687/paseo); never upstreamed.
// The build made ahead: GitHub builds the apps of the ready PRs before anyone says "build it"
// (`stageNext`, from every pass of fork-check-ahead.mjs), and fork-build.mjs uses them (`takeStage`)
// when they are what it is asked for. See "Built before you ask" in docs/fork-updates.md.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  activeForkBuild,
  CHECKED_SET,
  createTimer,
  dispatchFailureReason,
  IOS_IPA_WORKFLOW,
  isAlive,
} from "./fork-build-lib.mjs";
import {
  appFiles,
  appsResult,
  dropApps,
  IPHONE_NOTES,
  planApps,
  startApps,
  takeApps,
  uploadApps,
} from "./fork-apps.mjs";
import { findTreeRuns } from "./fork-check-github.mjs";
import { IOS_RELEASE_TAG, iosAssetName } from "./fork-ios-publish.mjs";
import { createJobs, createUploads } from "./fork-jobs.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { defaultFeedPath, planRecord, readFeed } from "./fork-updates-feed.mjs";

const buildsDir = path.join(os.homedir(), ".paseo-fork-build");
/** The finished build made ahead: written last, removed by the build that uses it. */
export const STAGE_FILE = path.join(buildsDir, "stage.json");
/**
 * The one GitHub makes now, or the last one that failed (`ended`): the build's `key`, its `commit`
 * and `tree`, the workflow run and its `plan`. `pid` is the pass at work on it.
 */
export const STAGE_TRY_FILE = path.join(buildsDir, "stage-try.json");

export function readJson(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.partial`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.partial`, file);
}

/** Every open PR by number, in one GitHub call. */
export function openPrs({ repo, cwd }) {
  const fields = "number,title,headRefName,headRefOid,baseRefName,isDraft";
  const done = spawnSync(
    "gh",
    ["pr", "list", "--repo", repo, "--state", "open", "--limit", "200", "--json", fields],
    { cwd, encoding: "utf8" },
  );
  if (done.status !== 0) throw new Error(`gh pr list: ${(done.stderr || "").trim()}`);
  return new Map(JSON.parse(done.stdout).map((info) => [info.number, info]));
}

/**
 * Why a build on top of commit `base` leaves this PR out, or null. `info` is openPrs' entry, `after`
 * what `base` has that main does not. Git tries the merge without touching the checkout: GitHub
 * keeps saying CONFLICTING about PRs that merge.
 */
export function skipReason(info, { root, base, after = null }) {
  if (!info) return "not open";
  if (info.isDraft) return "draft";
  if (info.baseRefName !== "main") return `targets ${info.baseRefName}, not main`;
  const ref = `origin/${info.headRefName}`;
  const tryMerge = ["merge-tree", "--write-tree", "--name-only", base, ref];
  const merge = spawnSync("git", tryMerge, { cwd: root, encoding: "utf8" });
  if (merge.status === 0) return null;
  // The merged tree and the files that clash, an empty line, then what git says about them. A merge
  // git could not try exits with 1 too, but prints no tree.
  const [result, ...messages] = merge.stdout.trim().split("\n\n");
  const [tree, ...files] = result.split("\n");
  if (!tree) throw new Error(`git could not try ${ref}: ${merge.stderr.trim()}`);
  // No file clashes when main split a folder in two and the PR adds a file to the old one.
  const where = files.length > 0 ? ` in ${files.join(", ")}` : `: ${messages.join(" ")}`;
  return `conflicts with main${after ? ` after ${after}` : ""}${where}`;
}

/**
 * What a build of `prs` on top of main commit `base` is made from. Equal keys mean the same merges,
 * so the same files and commit messages. Anything new on main, on a PR's branch or in its title
 * makes another key.
 */
export function stageKey({ base, prs, open }) {
  return JSON.stringify([
    base,
    ...prs.map((pr) => {
      const info = open.get(pr);
      return [pr, info?.headRefOid ?? null, info?.title ?? null, info?.isDraft ?? null];
    }),
  ]);
}

/** Deletes uploaded files no feed names. One that is gone already, or GitHub being away, is fine. */
export function deleteAssets(assets) {
  for (const { tag, name } of assets) {
    spawnSync("gh", ["release", "delete-asset", tag, name, "--repo", REPO, "--yes"]);
  }
}

/** The daemon hosts a build makes, from ~/.paseo-fork-remotes; `local` is this machine. */
export function forkHosts() {
  const file = path.join(os.homedir(), ".paseo-fork-remotes");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  return lines.map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
}

/** The iPhone build of fork build `id` on GitHub (the workflow's run-name), or null. */
export function iosRun(id) {
  const which = ["--repo", REPO, "--workflow", IOS_IPA_WORKFLOW, "--limit", "20"];
  const listed = spawnSync(
    "gh",
    ["run", "list", ...which, "--json", "databaseId,displayTitle,status"],
    { encoding: "utf8" },
  );
  if (listed.status !== 0) return null;
  return JSON.parse(listed.stdout).find((run) => run.displayTitle.endsWith(` ${id}`)) ?? null;
}

/** The branch that keeps an unpushed commit on GitHub while its Mac builds the iPhone app of it. */
export const iosBranch = (id) => `fork-ios/${id}`;
export const dropIosBranch = (id) => [
  "api",
  "--method",
  "DELETE",
  `repos/${REPO}/git/refs/heads/${iosBranch(id)}`,
];

/** Starts the iPhone build on GitHub's Mac. Returns why it did not start, or null. */
export function startIosRun({ root, sha, id, ahead = false }) {
  if (ahead) {
    const ref = `${sha}:refs/heads/${iosBranch(id)}`;
    const push = spawnSync("git", ["push", "--quiet", "origin", ref], {
      cwd: root,
      encoding: "utf8",
    });
    if (push.status !== 0) return push.stderr.trim();
  }
  const inputs = ["-f", `sha=${sha}`, "-f", `build=${id}`, ...(ahead ? ["-f", "ahead=true"] : [])];
  const dispatch = spawnSync(
    "gh",
    ["workflow", "run", IOS_IPA_WORKFLOW, "--repo", REPO, "--ref", "main", ...inputs],
    { cwd: root, encoding: "utf8" },
  );
  if (dispatch.status === 0) return null;
  if (ahead) spawnSync("gh", dropIosBranch(id));
  return dispatchFailureReason(`${dispatch.stderr ?? ""}${dispatch.error ?? ""}`, IOS_IPA_WORKFLOW);
}

/** Stops an iPhone build nobody will use; it holds the workflow's only place in line. */
export function cancelIosRun(id) {
  spawnSync("gh", dropIosBranch(id));
  const run = iosRun(id);
  if (run && run.status !== "completed") {
    spawnSync("gh", ["run", "cancel", String(run.databaseId), "--repo", REPO]);
  }
}

/** Throws away a finished build made ahead that nobody will use. Its logs stay. */
export function discardStage(
  staged,
  { stageFile = STAGE_FILE, remove = deleteAssets, cancel = cancelIosRun } = {},
) {
  rmSync(stageFile, { force: true });
  for (const file of staged.files) rmSync(file, { force: true });
  if (staged.iosRun) cancel(staged.id);
  remove(staged.assets);
}

/** Stops the build GitHub makes ahead and forgets it. */
function dropTry(state, { tryFile = STAGE_TRY_FILE, drop = dropApps, cancel = cancelIosRun } = {}) {
  rmSync(tryFile, { force: true });
  if (state.ended || !state.runId) return;
  drop(state);
  if (state.iosRun) cancel(state.id);
}

/**
 * What was made ahead for exactly `key`: `{ staged }` when it is finished, `{ going }` when GitHub
 * still builds it, else `{}`. A pass at work on it is waited for. One of something else is stopped
 * and thrown away, because this build moves main from under it. Taking either removes its record, so
 * it is used once and is this build's to clean up.
 */
export async function takeStage({
  key,
  log,
  stageFile = STAGE_FILE,
  tryFile = STAGE_TRY_FILE,
  drop = dropApps,
  remove = deleteAssets,
  cancel = cancelIosRun,
  poll = 500,
}) {
  await waitForPass({ key, log, tryFile, poll });
  const state = readJson(tryFile);
  const usable = state?.key === key && state.runId && !state.ended;
  if (usable) rmSync(tryFile);
  else if (state) dropTry(state, { tryFile, drop, cancel });

  const staged = readJson(stageFile);
  if (staged !== null) {
    const missing = staged.files.filter((file) => !existsSync(file));
    if (staged.key === key && missing.length === 0) {
      rmSync(stageFile);
      return { staged };
    }
    if (missing.length > 0) log(`the build made ahead lost ${missing.join(", ")}`);
    discardStage(staged, { stageFile, remove, cancel });
  }
  return usable ? { going: state } : {};
}

async function waitForPass({ key, log, tryFile, poll }) {
  const working = readJson(tryFile);
  if (!working?.pid || !isAlive(working.pid)) return;
  // A pass that only finishes files of another build would go on for a minute for nothing. One that
  // starts a run on GitHub must get to write down which.
  if (working.key !== key && working.runId) process.kill(working.pid, "SIGTERM");
  log("waiting for the build made ahead");
  while (isAlive(working.pid)) await sleep(poll);
}

/**
 * One step toward the next build's apps, for a pass of fork-check-ahead.mjs: starts GitHub on them
 * when the ready PRs are new, and once it is done and the check of the same files is green, takes
 * them in, so "build it" only has to publish. Everything slow happens on GitHub. `next` is the merge
 * that pass worked out, `open` the open PRs. A build that failed is not tried again for the same
 * PRs; "build it" then starts its own.
 */
export async function stageNext({ root, next, open, log, workflowRef }) {
  const key = next.tree === null ? null : stageKey({ base: next.base, prs: next.included, open });
  const finished = readJson(STAGE_FILE);
  if (finished && finished.base !== next.base) discardStage(finished);
  let state = readJson(STAGE_TRY_FILE);
  // The key leaves upstream out, and the check waits for the tree with its newest commits.
  if (state && (state.key !== key || state.tree !== next.tree)) {
    dropTry(state);
    state = null;
  }
  if (key === null || finished?.key === key || state?.ended) return;

  if (!state?.runId) {
    const { base, sha: commit, tree, included: prs } = next;
    const wanted = { key, base, commit, tree, prs };
    writeJson(STAGE_TRY_FILE, { ...wanted, pid: process.pid });
    // Written first, asked second: a build that starts now either is seen here or sees the pid.
    const started =
      !activeForkBuild() && (await startAhead({ root, state: wanted, open, log, workflowRef }));
    if (started) writeJson(STAGE_TRY_FILE, { ...wanted, ...started, pid: null });
    else rmSync(STAGE_TRY_FILE);
    return;
  }
  writeJson(STAGE_TRY_FILE, { ...state, pid: process.pid });
  const outcome = activeForkBuild()
    ? "going"
    : await collectAhead({ root, state, log, workflowRef });
  if (outcome === "going") {
    writeJson(STAGE_TRY_FILE, { ...state, pid: null });
  } else if (outcome === "kept") {
    rmSync(STAGE_TRY_FILE);
  } else {
    dropTry(state);
    writeJson(STAGE_TRY_FILE, { ...state, ended: true, pid: null });
  }
}

/** Finishes the build of `state` when GitHub has made and checked it: "going", "failed" or "kept". */
async function collectAhead({ root, state, log, workflowRef }) {
  if (state.pid) {
    // systemd stopped the last pass while it took the apps in, and would stop this one too.
    log("not built ahead: the last pass did not get to its end");
    return "failed";
  }
  const passed = appsResult(state.runId);
  if (passed === null) return "going";
  if (!passed) {
    log(`not built ahead: ${state.runUrl} failed`);
    return "failed";
  }
  const checked = await findTreeRuns({ repo: REPO, tree: state.tree, log, workflowRef });
  if (!checked.passed && !checked.failed) return "going";
  if (!checked.passed) {
    log("not built ahead: its check failed");
    return "failed";
  }
  try {
    const kept = await finishAhead({ root, state, runUrl: checked.passed.url, log });
    return kept ? "kept" : "failed";
  } catch (error) {
    log(`not built ahead: ${error.message}`);
    return "failed";
  }
}

/** Puts GitHub to work on the build of `state.commit`. Returns what to remember, or null. */
async function startAhead({ root, state, open, log, workflowRef }) {
  const { commit, prs } = state;
  const id = new Date()
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "");
  const checkout = prepareCheckout(root, commit);
  const plan = planApps({ root: checkout, hosts: forkHosts() });
  const run = await startApps({ root, sha: commit, id, apps: plan.apps, log, workflowRef });
  if (run.problem) {
    log(`not built ahead yet: ${run.problem}`);
    return null;
  }
  const iosRunning =
    plan.ios.code === 6 && startIosRun({ root, sha: commit, id, ahead: true }) === null;
  const merged = prs.map((pr) => `#${pr} ${open.get(pr).title}`);
  return { ...run, id, plan, iosRun: iosRunning, merged };
}

/** Takes in what GitHub made for `state` and writes the record "build it" takes; false on failure. */
async function finishAhead({ root, state, runUrl, log }) {
  const { id, commit, plan } = state;
  const dir = path.join(buildsDir, id);
  mkdirSync(dir, { recursive: true });
  const checkout = prepareCheckout(root, commit);
  const jobs = createJobs({ root: checkout, logDir: dir, timer: createTimer(log), log });
  const uploads = createUploads({ jobs, logDir: dir });
  const { mac, macMeta, apk, iphoneDir, ipa } = appFiles(dir);
  let kept = false;
  process.on("exit", () => {
    if (kept) return;
    for (const file of [mac, macMeta, apk, iphoneDir])
      rmSync(file, { recursive: true, force: true });
    deleteAssets(uploads.all());
  });
  // takeStage stops a build of something else.
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));

  const apps = takeApps({ jobs, runId: state.runId, id, plan, dir });
  const wanted = planRecord({ root: checkout, feed: readFeed(defaultFeedPath(os.homedir())) });
  uploadApps({ uploads, apps, wanted, id, dir });
  // The pass covers every file; whether each merged PR has its feature file is in the history.
  const list = jobs.build("list", "node", ["scripts/fork-check.mjs", "--job", "list"]);
  const android = await apps.android;
  // Other images came with the JavaScript: "build it" builds the whole APK.
  const apkHere = plan.android === "here" || android?.code === 6;
  const results = [await apps.desktop, await apps.daemon, apkHere ? null : android].filter(Boolean);
  const iphone = await apps.iphone;
  const failed = [...results, await list].filter((result) => !result.ok);
  if (!iphone.ok && !IPHONE_NOTES[iphone.code]) failed.push(iphone);
  if (failed.length > 0) {
    log(`not built ahead: ${failed.map(({ name, logPath }) => `${name} (${logPath})`).join(", ")}`);
    return false;
  }
  // An upload that failed is left out, so the publish step makes it again.
  const assets = await uploads.sent();
  if (state.iosRun) assets.push({ tag: IOS_RELEASE_TAG, name: iosAssetName(id) });
  const older = readJson(STAGE_FILE);
  if (older) discardStage(older);
  kept = true;
  writeJson(STAGE_FILE, {
    key: state.key,
    base: state.base,
    id,
    commit,
    merged: state.merged,
    report: `## Fork check: PASS (already checked)\n\nThese exact files passed in ${runUrl}`,
    results,
    iphone,
    iosRun: state.iosRun,
    apkHere,
    files: [mac, macMeta, ...(apkHere ? [] : [apk]), ...(iphone.ok ? [ipa] : [])],
    assets,
  });
  writeJson(CHECKED_SET, { base: state.base, prs: state.prs, runUrl });
  dropApps({ id });
  log(`built ahead: ${state.merged.join(", ")}`);
  return true;
}

/** Puts ../paseo-stage, a worktree without node_modules, on `commit` and returns its path. */
function prepareCheckout(root, commit) {
  const git = (cwd, ...gitArgs) => {
    const done = spawnSync("git", gitArgs, { cwd, encoding: "utf8" });
    if (done.status !== 0) throw new Error(`git ${gitArgs.join(" ")}: ${done.stderr.trim()}`);
  };
  const checkout = path.join(path.dirname(root), "paseo-stage");
  if (!existsSync(checkout)) {
    git(root, "worktree", "add", "--quiet", "--detach", checkout, commit);
    spawnSync("mise", ["trust", "--quiet", checkout]);
  }
  git(checkout, "checkout", "--quiet", "--force", "--detach", commit);
  // Links, so the push credentials stay in one place. The folder itself is real: git ignores
  // `.secrets/`, which a link to a folder does not match, and an untracked file means a full build.
  const from = path.join(root, "packages/app/.secrets");
  const to = path.join(checkout, "packages/app/.secrets");
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (!existsSync(path.join(to, name))) {
      symlinkSync(path.join(from, name), path.join(to, name));
    }
  }
  return checkout;
}
