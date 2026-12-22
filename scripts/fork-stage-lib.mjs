// Fork-only (Khang5687/paseo); never upstreamed.
// What fork-stage.mjs (builds the ready PRs ahead) and fork-build.mjs (uses that build) share: which
// PRs, in which order, and whether a build made ahead is the one asked for. See "Built before you
// ask" in docs/fork-updates.md.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { IOS_IPA_WORKFLOW, isAlive } from "./fork-build-lib.mjs";
import { REPO } from "./fork-release-lib.mjs";

export const STAGE_UNIT = "paseo-fork-stage.service";
const buildsDir = path.join(os.homedir(), ".paseo-fork-build");
/** The finished build made ahead: written last, removed by the build that uses it. */
export const STAGE_FILE = path.join(buildsDir, "stage.json");
/** The build under way, or the last one tried: `{ key, pid }`. */
export const STAGE_TRY_FILE = path.join(buildsDir, "stage-try.json");

export function readJson(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.partial`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.partial`, file);
}

/**
 * The PRs whose `## Open` entry in the handoff file is `ready`, in merge order: by number, but a PR
 * comes after the ones its entry names in "stacked on: #N" or "merge after #N". A PR stacked on one
 * that is open and not ready is left out.
 */
export function readyPrs(handoff) {
  const open = /^## Open\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(handoff)?.[1] ?? "";
  const entries = new Map();
  for (const entry of open.split(/^(?=### )/m)) {
    const pr = Number(/^### #(\d+) /.exec(entry)?.[1]);
    if (!pr) continue;
    const stacked = /^- stacked on: *#(\d+)/im.exec(entry)?.[1];
    entries.set(pr, {
      ready: /^- status: *ready *$/m.test(entry),
      stacked: stacked ? Number(stacked) : null,
      after: [...entry.matchAll(/merge after #(\d+)/gi)].map((match) => Number(match[1])),
    });
  }
  const order = [];
  const visit = (pr, seen) => {
    const entry = entries.get(pr);
    if (!entry) return true; // Merged already, or never listed.
    if (!entry.ready || seen.includes(pr)) return false;
    if (order.includes(pr)) return true;
    const above = [...seen, pr];
    for (const other of entry.after) visit(other, above);
    if (entry.stacked !== null && !visit(entry.stacked, above)) return false;
    order.push(pr);
    return true;
  };
  for (const pr of [...entries.keys()].toSorted((a, b) => a - b)) visit(pr, []);
  return order;
}

/** Every open PR by number, in one GitHub call. */
export function openPrs({ repo, cwd }) {
  const fields = "number,title,headRefName,headRefOid,baseRefName,isDraft,mergeable";
  const done = spawnSync(
    "gh",
    ["pr", "list", "--repo", repo, "--state", "open", "--limit", "200", "--json", fields],
    { cwd, encoding: "utf8" },
  );
  if (done.status !== 0) throw new Error(`gh pr list: ${(done.stderr || "").trim()}`);
  return new Map(JSON.parse(done.stdout).map((info) => [info.number, info]));
}

/** Why the build leaves this PR out, or null. `info` is openPrs' entry. */
export function skipReason(info) {
  if (!info) return "not open";
  if (info.isDraft) return "draft";
  if (info.baseRefName !== "main") return `targets ${info.baseRefName}, not main`;
  if (info.mergeable === "CONFLICTING") return "GitHub reports CONFLICTING";
  return null;
}

/**
 * What a build of `prs` on top of main commit `base` is made from. Equal keys mean the same merges,
 * so the same files and commit messages. Anything new on main, on a PR's branch or in its title
 * makes another key. GitHub works out CONFLICTING late, so it stays out of the key: the merge
 * itself finds the same.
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

/** How `fork-build.mjs --stage` ends when its check was stopped, not red. */
export const RETRY_STAGE = 5;
export function wasCancelled(runId) {
  const view = ["run", "view", String(runId), "--repo", REPO, "--json", "conclusion"];
  const { status, stdout } = spawnSync("gh", view, { encoding: "utf8" });
  return status === 0 && JSON.parse(stdout).conclusion === "cancelled";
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

/**
 * The build made ahead for exactly `key`, or null. One still being made is waited for; one of
 * something else is stopped, because this build needs the machine, and thrown away, because this
 * build moves main from under it. Taking it removes the record, so it is used once.
 */
export async function takeStage({
  key,
  log,
  stageFile = STAGE_FILE,
  tryFile = STAGE_TRY_FILE,
  stop = () => spawnSync("systemctl", ["--user", "stop", STAGE_UNIT]),
  remove = deleteAssets,
  cancel = cancelIosRun,
  poll = 500,
}) {
  const running = readJson(tryFile);
  if (running && isAlive(running.pid)) {
    if (running.key === key) {
      log("this build is being made ahead already; waiting for it");
      while (isAlive(running.pid)) await sleep(poll);
    } else {
      log("stopping the build made ahead: it is of something else");
      stop();
    }
  }
  const staged = readJson(stageFile);
  if (staged === null) return null;
  const missing = staged.files.filter((file) => !existsSync(file));
  if (staged.key !== key || missing.length > 0) {
    if (missing.length > 0) log(`the build made ahead lost ${missing.join(", ")}`);
    discardStage(staged, { stageFile, remove, cancel });
    return null;
  }
  rmSync(stageFile);
  return staged;
}
