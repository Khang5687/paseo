#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// "Build it" in one command, run in the main checkout on fork main. See "Build it" in CLAUDE.md.
//
//   node scripts/fork-build.mjs --pr 81 --pr 83   sync upstream, merge those PRs in that order,
//                                                 check once, push, then build everything
//   node scripts/fork-build.mjs                   no PRs: sync and build what main has
//   --no-e2e       check without the Playwright specs (always local)
//   --no-github    check here instead of on GitHub Actions
//   --no-android   skip the APK
//   --no-mac-publish   do not put the Mac app on the GitHub `mac-updates` release
//   --no-android-publish   do not put the APK on the GitHub `android-updates` release
//   --no-ios       do not start the iPhone build (fork-ios-ipa.yml) on GitHub Actions
//   --dry-run      say what would happen; merge, push and build nothing (any branch)
//   --stage        make all of it ahead for a later "build it" and push nothing; fork-stage.mjs
//                  starts it in its own worktree, on a detached commit
//
// 1. Free disk must be at least 8 GB.
// 2. Pull origin/main. Merge upstream through `fork-sync --no-check` unless main already
//    contains upstream/main (the nightly schedule usually applied it) or a quick test merge
//    conflicts. On sync conflicts the build goes on without the sync. When these PRs are already
//    built ahead on this main (fork-stage-lib.mjs), that build is used: main moves to its commit
//    and only the push and steps 6 to 8 are left.
// 3. Merge each PR with `git merge --no-ff origin/<branch> -m "Merge #N: <title>"`. Drafts, closed
//    PRs and conflicting ones are skipped and listed.
// 4. The check on the merged result: typecheck, lint, unit tests and e2e specs run on GitHub Actions
//    (fork-check-github.mjs, .github/workflows/fork-check.yml: the merged commit goes to a throwaway
//    branch fork-check/<time>, deleted afterwards) while fork-prepare runs here. A merged tree that
//    already passed there is not checked again. Actions off, the
//    workflow missing from main, GitHub unreachable or the run too slow fall back to the local
//    `fork-check --e2e`, and the summary says so. Main is pushed only when it passes; when it fails
//    nothing is pushed and the merges stay on local main for inspection.
// 5. Desktop build (fork-update.sh --build-only), remote daemon builds, the APK
//    (fork-android-apk.mjs) and the iPhone app (fork-ios-ipa.mjs) at the same time; the APK waits
//    for the desktop build when the disk cannot hold both. They start as soon as fork-prepare is
//    done and run while GitHub checks; what they make stays in the log dir (the daemon build stays
//    out of `next`) until the check is green and main is pushed, and is thrown away when it is
//    not. Nothing is installed and no daemon is restarted. On Linux the desktop build
//    is the Mac app tarball (fork-mac-app.mjs), written to the log dir for the Mac to fetch, and a
//    `local` line in ~/.paseo-fork-remotes builds this machine's own fork daemon; other hosts
//    build after the push, since they fetch the commit from GitHub.
// 6. The update feed (scripts/fork-updates-feed.mjs, docs/fork-updates.md): one record per built
//    main, so phones and Mac windows offer the build. Test-only builds publish no app.
// 7. A record that offers the Mac app also goes to the GitHub release `mac-updates`
//    (scripts/fork-mac-publish.mjs) for Macs that cannot reach this host. A failure is one
//    summary line, never a failed build. A record that offers the APK goes to the GitHub release
//    `android-updates` (scripts/fork-android-publish.mjs), where the phone downloads it with
//    Android's download manager; when that fails the phone downloads through the daemon.
// 8. A new feed record also publishes the iPhone app to the `ios-updates` release. When only
//    JavaScript changed, step 5 made it here; otherwise this starts .github/workflows/
//    fork-ios-ipa.yml, which builds it on a Mac. A failure is one summary line, never a failed
//    build.
//
// Logs and the summary go to ~/.paseo-fork-build/<time>/. Exit codes: 0 pushed and every build
// passed, 1 something failed (see the summary), 4 not enough disk. When PASEO_FORK_BUILD_RESULT
// names a file, the exit code, merged PRs and skipped PRs are also written there as JSON.
// Agents do not run this directly; they start scripts/fork-build-bg.mjs, which runs it detached.
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  ANDROID_MIN_FREE_GB,
  createTimer,
  dispatchFailureReason,
  formatSeconds,
  freeGb,
  checkoutProblem,
  gitRoot,
  IOS_IPA_WORKFLOW,
  MIN_FREE_GB,
  planBuilds,
  GITHUB_CHECK_WORKFLOW,
  CHECKED_SET,
} from "./fork-build-lib.mjs";
import { ANDROID_RELEASE_TAG, androidAssetName } from "./fork-android-publish.mjs";
import {
  findTreeRuns,
  planNextBuild,
  startGithubCheck,
  waitGithubCheck,
} from "./fork-check-github.mjs";
import { IOS_RELEASE_TAG, iosAssetName } from "./fork-ios-publish.mjs";
import { loadFeatures } from "./fork-lib.mjs";
import { MAC_RELEASE_TAG, macAssetName } from "./fork-mac-publish.mjs";
import { REPO } from "./fork-release-lib.mjs";
import {
  cancelIosRun,
  dropIosBranch,
  iosBranch,
  deleteAssets,
  discardStage,
  iosRun,
  openPrs,
  readJson,
  RETRY_STAGE,
  skipReason,
  STAGE_FILE,
  stageKey,
  takeStage,
  writeJson,
} from "./fork-stage-lib.mjs";
import { defaultFeedPath, planRecord, publishBuild, readFeed } from "./fork-updates-feed.mjs";

const { values: args } = parseArgs({
  options: {
    pr: { type: "string", multiple: true, default: [] },
    "no-e2e": { type: "boolean", default: false },
    "no-android": { type: "boolean", default: false },
    "no-github": { type: "boolean", default: false },
    "no-mac-publish": { type: "boolean", default: false },
    "no-android-publish": { type: "boolean", default: false },
    "no-ios": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    stage: { type: "boolean", default: false },
  },
});
const dryRun = args["dry-run"];
const prs = args.pr.map(Number);

const log = (message) => process.stderr.write(`[fork-build] ${message}\n`);
const root = gitRoot();
const timer = createTimer(log);
const stamp = new Date()
  .toISOString()
  .replace(/\.\d+Z$/, "Z")
  .replaceAll(":", "");
const logDir = path.join(os.homedir(), ".paseo-fork-build", stamp);
mkdirSync(logDir, { recursive: true });

// tsc of the server and Metro need more than the 2 GB Node takes by itself on this machine.
process.env.NODE_OPTIONS ??= "--max-old-space-size=6144";

const summary = [];
const merged = [];
const skipped = [];
function finish(code) {
  const text = [
    `# Fork build ${stamp}${dryRun ? " (dry run)" : ""}`,
    "",
    ...summary,
    "",
    "## Timing",
    "",
    timer.table(),
    "",
    `Logs: ${logDir}`,
  ].join("\n");
  writeFileSync(path.join(logDir, "summary.md"), `${text}\n`);
  // fork-build-bg.mjs reads this to tell its agent what happened; the summary text alone is not parsed.
  if (process.env.PASEO_FORK_BUILD_RESULT) {
    const result = { code, dryRun, merged, skipped, summaryPath: path.join(logDir, "summary.md") };
    writeFileSync(process.env.PASEO_FORK_BUILD_RESULT, `${JSON.stringify(result)}\n`);
  }
  process.stdout.write(`${text}\n`);
  process.exit(code);
}

function git(gitArgs, { allowFail = false } = {}) {
  const result = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
  if (result.status !== 0 && !allowFail) {
    summary.push(`- git ${gitArgs.join(" ")} failed: ${result.stderr.trim()}`);
    finish(1);
  }
  return { ok: result.status === 0, out: result.stdout.trim(), err: result.stderr.trim() };
}

// Runs a step in the foreground; its output goes to stderr so the integrator sees progress.
function step(name, command, commandArgs, env = process.env) {
  log(`${name}: ${command} ${commandArgs.join(" ")}`);
  return timer.run(name, () =>
    spawnSync(command, commandArgs, { cwd: root, env, stdio: ["ignore", 2, 2] }),
  ).status;
}

// 1. Disk.
const free = freeGb();
summary.push(`- Disk: ${free.toFixed(1)} GB free at start.`);
if (free < MIN_FREE_GB) {
  summary.push(`- Stopped: below ${MIN_FREE_GB} GB. Ask the owner to free space.`);
  finish(4);
}

// 2. Main and upstream.
let problem = checkoutProblem(root);
if (args.stage) {
  const branch = git(["branch", "--show-current"]).out;
  problem = branch
    ? `--stage resets its checkout, and this one is on ${branch}; run fork-stage.mjs`
    : null;
}
if (problem) {
  if (!dryRun) {
    summary.push(`- Stopped: ${problem}`);
    finish(1);
  }
  summary.push(`- ${problem} (dry run continues).`);
}
timer.run("fetch", () => git(["fetch", "--quiet", "--multiple", "--jobs=2", "origin", "upstream"]));
if (args.stage) git(["checkout", "--quiet", "--force", "--detach", "origin/main"]);
else if (!dryRun) git(["merge", "--quiet", "--ff-only", "origin/main"]);
if (!dryRun && git(["rev-parse", "HEAD"]).out !== git(["rev-parse", "origin/main"]).out) {
  summary.push(
    "- Stopped: local main has commits that are not on origin/main (a failed earlier run?)." +
      " Look at them, then `git reset --hard origin/main` and rerun.",
  );
  finish(1);
}
const startSha = git(["rev-parse", "--short", "origin/main"]).out;

const repo = /github\.com[:/](.+?)(\.git)?$/.exec(git(["remote", "get-url", "origin"]).out)?.[1];
let open = new Map();
if (prs.length > 0) {
  try {
    open = timer.run("read PRs", () => openPrs({ repo, cwd: root }));
  } catch (error) {
    summary.push(`- Stopped: ${error.message}`);
    finish(1);
  }
}
const key = stageKey({ base: git(["rev-parse", "origin/main"]).out, prs, open });
// A build made ahead is a whole one, so a run that leaves something out never uses it.
const whole = Object.entries(args).every(([name, value]) => !name.startsWith("no-") || !value);
const staged = args.stage || dryRun ? null : await takeStage({ key: whole ? key : null, log });
if (dryRun && readJson(STAGE_FILE)?.keys.includes(key)) {
  summary.push("- Built ahead: these PRs are ready made; a real run only publishes them.");
}

let synced = false;
const incoming = Number(
  git(["rev-list", "--count", `${staged?.commit ?? "origin/main"}..upstream/main`]).out,
);
if (staged) {
  git(["merge", "--quiet", "--ff-only", staged.commit]);
  merged.push(...staged.merged);
  skipped.push(...staged.skipped);
  summary.push(
    `- Built ahead: merged, checked and built before you asked (${staged.dir}/summary.md).` +
      ` Upstream: ${incoming === 0 ? "nothing left" : `${incoming} commit(s) wait for the nightly sync`}.`,
  );
} else if (incoming === 0) {
  timer.record("upstream sync", 0, "skipped: main already contains upstream/main");
  summary.push(`- Upstream: main ${startSha} already contains upstream/main.`);
} else if (dryRun) {
  timer.record("upstream sync", 0, `would merge ${incoming} commit(s)`);
  summary.push(`- Upstream: ${incoming} commit(s) to merge through fork-sync --no-check.`);
} else if (
  // Exit 1 is a conflict. fork-sync takes minutes to find the same and lists the files; the nightly
  // run does that.
  timer.run("upstream test merge", () =>
    spawnSync("git", ["merge-tree", "--write-tree", "origin/main", "upstream/main"], {
      cwd: root,
      stdio: "ignore",
    }),
  ).status === 1
) {
  timer.record("upstream sync", 0, "skipped: the merge conflicts");
  summary.push(
    `- Upstream: NOT synced, ${incoming} commit(s) conflict with main (last report` +
      " ~/.paseo-fork-sync/last-report.md). Building without them; the weekly sync resolves it.",
  );
} else if (args.stage) {
  // The merge fork-sync makes, without its report on what upstream touches.
  timer.run("upstream merge", () =>
    git([
      "merge",
      "--quiet",
      "--no-ff",
      "upstream/main",
      "-m",
      "Merge upstream/main into fork main",
    ]),
  );
  synced = true;
  summary.push(`- Upstream: merged ${incoming} commit(s) cleanly.`);
} else {
  const syncLog = path.join(logDir, "fork-sync.md");
  log(`upstream sync: node scripts/fork-sync.mjs --no-check (report ${syncLog})`);
  const out = openSync(syncLog, "w");
  const status = timer.run("upstream sync", () =>
    spawnSync("node", ["scripts/fork-sync.mjs", "--no-check"], {
      cwd: root,
      stdio: ["ignore", out, 2],
    }),
  ).status;
  closeSync(out);
  if (status === 0) {
    git(["merge", "--quiet", "--ff-only", "fork-sync"]);
    synced = true;
    summary.push(`- Upstream: merged ${incoming} commit(s) cleanly (report ${syncLog}).`);
  } else if (status === 2) {
    summary.push(
      `- Upstream: NOT synced, the merge conflicts (report ${syncLog}). Building without it;` +
        " resolve with `node scripts/fork-sync.mjs --apply` later.",
    );
  } else if (status === 3) {
    summary.push(
      `- Upstream: NOT synced, another fork-sync is running or ../paseo-sync holds sync work in` +
        ` progress (report ${syncLog}). Building without it.`,
    );
  } else {
    summary.push(`- Stopped: fork-sync exited ${status}. Report ${syncLog}.`);
    finish(1);
  }
}

// 3. PRs.
let last = synced ? "the upstream sync" : null;
const wouldMerge = [];
const mergedPrs = [];
for (const pr of staged ? [] : prs) {
  const info = open.get(pr);
  const reason = skipReason(info);
  if (reason) {
    skipped.push(`#${pr}${info ? ` ${info.headRefName}` : ""}: ${reason}`);
    continue;
  }
  const ref = `origin/${info.headRefName}`;
  if (dryRun) {
    // Each PR alone against origin/main; the real run merges them one after another.
    // No --quiet: git before 2.45 (Ubuntu 24.04 ships 2.43) rejects it; exit code 1 means conflicts.
    const probe = git(["merge-tree", "--write-tree", "origin/main", ref], {
      allowFail: true,
    });
    if (probe.ok) {
      merged.push(`#${pr} ${info.title} (would merge ${ref})`);
      wouldMerge.push({ pr, title: info.title, head: ref });
    } else skipped.push(`#${pr} ${info.headRefName}: conflicts with main as it is now`);
    continue;
  }
  const merge = timer.run(`merge #${pr}`, () =>
    git(["merge", "--quiet", "--no-ff", ref, "-m", `Merge #${pr}: ${info.title}`], {
      allowFail: true,
    }),
  );
  if (!merge.ok) {
    const files = git(["diff", "--name-only", "--diff-filter=U"], { allowFail: true }).out;
    git(["merge", "--abort"], { allowFail: true });
    const where = files ? ` in ${files.split("\n").join(", ")}` : "";
    skipped.push(
      `#${pr} ${info.headRefName}: conflicts with main${last ? ` after ${last}` : ""}${where}`,
    );
    continue;
  }
  merged.push(`#${pr} ${info.title}`);
  mergedPrs.push(pr);
  last = `#${pr}`;
}

// 5. The builds, defined here because they start during the check when GitHub runs it.
const buildPlan = planBuilds({ freeGb: freeGb(), android: !args["no-android"] });
if (args.stage && (buildPlan.stop || buildPlan.android === "no-disk")) {
  summary.push("- Stopped: not enough disk to build ahead.");
  finish(4);
}
const remotesFile = path.join(os.homedir(), ".paseo-fork-remotes");
const hosts = existsSync(remotesFile)
  ? readFileSync(remotesFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
  : [];
/** The id baked into the apps and where they are: this run's, or those of the build made ahead. */
const made = staged ?? { id: stamp, dir: logDir };
const macApp = path.join(made.dir, "Paseo-mac-arm64.tgz");
const apkPath = path.join(os.homedir(), "Downloads", "paseo-fork-main.apk");
const stagedApk = path.join(made.dir, "android.apk");
const iphoneDir = path.join(made.dir, "iphone");
// fork-ios-ipa.mjs's exit codes that are answers, not failures.
const IPHONE_NOTES = { 5: "no phone file changed", 6: "needs a full build on GitHub" };

let buildsStarted = Date.now();
let stopped = false;
const children = new Set();
function build(name, command, commandArgs, { env = {}, notes = {} } = {}) {
  const logPath = path.join(logDir, `${name.replaceAll(" ", "-")}.log`);
  if (stopped) return Promise.resolve({ name, ok: false, code: null, logPath });
  const out = openSync(logPath, "w");
  const t = Date.now();
  log(`${name}: started (log ${logPath})`);
  return new Promise((resolve) => {
    // A process group of its own, so a red check stops everything the build started.
    const child = spawn(command, commandArgs, {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["ignore", out, out],
      detached: true,
    });
    children.add(child);
    child.on("close", (code) => {
      children.delete(child);
      closeSync(out);
      const seconds = (Date.now() - t) / 1000;
      const failure = stopped ? "stopped" : `FAILED (exit ${code})`;
      const note = code === 0 ? "ok" : (notes[code] ?? failure);
      timer.record(
        name,
        seconds,
        `${note}, started at +${formatSeconds((t - buildsStarted) / 1000)}`,
      );
      resolve({ name, ok: code === 0, code, logPath });
    });
  });
}
function stopBuilds() {
  stopped = true;
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // It ended on its own.
    }
  }
}
process.on("exit", stopBuilds);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));

/** Whether this build made ahead started its iPhone build on GitHub. */
let iosAhead = false;
/** Starts the iPhone build on GitHub's Mac. Returns why it did not start, or null. */
function startIosRun({ sha, id, ahead = false }) {
  if (ahead) {
    const ref = `${sha}:refs/heads/${iosBranch(id)}`;
    const push = git(["push", "--quiet", "origin", ref], { allowFail: true });
    if (!push.ok) return push.err;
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

/** Starts every build of HEAD. `pushed` is false while the check still runs. */
function startBuilds({ pushed }) {
  buildsStarted = Date.now();
  // On Linux the Mac app tarball goes beside this run's logs; the Mac's fork-update.sh fetches it
  // and takes only builds of a pushed main. PASEO_FORK_BUILD_ID is baked into the apps, so each
  // knows which feed record it is.
  const id = { PASEO_FORK_BUILD_ID: stamp };
  const desktop = build("desktop", "scripts/fork-update.sh", ["--build-only"], {
    env: { ...id, PASEO_FORK_MAC_APP_OUT: logDir },
  });
  const apk = () =>
    build("android", "node", ["scripts/fork-android-apk.mjs", "--out", stagedApk], { env: id });
  const jobs = [desktop];
  let android = null;
  if (buildPlan.android === "parallel") android = apk();
  if (buildPlan.android === "after-desktop") android = desktop.then(apk);
  if (android) jobs.push(android);
  // An unpushed commit exists only here, so only this machine's daemon can be built from it.
  for (const host of pushed ? hosts : hosts.filter((name) => name === "local")) {
    const head = pushed ? [] : ["--head"];
    jobs.push(build(`remote ${host}`, "scripts/fork-remote-daemon.sh", [host, "build", ...head]));
  }
  let iphone = args["no-ios"]
    ? null
    : build("iphone", "node", ["scripts/fork-ios-ipa.mjs", "--out", iphoneDir], {
        env: id,
        notes: IPHONE_NOTES,
      });
  if (args.stage) {
    iphone = iphone.then((result) => {
      if (result.code === 6 && !stopped) {
        const sha = git(["rev-parse", "HEAD"]).out;
        iosAhead = startIosRun({ sha, id: stamp, ahead: true }) === null;
      }
      return result;
    });
  }
  if (pushed) {
    kept = true;
  } else {
    // Uploading takes a minute, so each app goes up while GitHub checks. No feed names it until the
    // publish step, and a red check deletes it again.
    const plan = planRecord({ root, feed: readFeed(defaultFeedPath(os.homedir())) });
    if (plan.mac && !args["no-mac-publish"]) {
      upload(desktop, MAC_RELEASE_TAG, macAssetName(stamp), macApp);
    }
    if (android && plan.phone && !args["no-android-publish"]) {
      upload(android, ANDROID_RELEASE_TAG, androidAssetName(stamp), stagedApk);
    }
    if (iphone) {
      upload(iphone, IOS_RELEASE_TAG, iosAssetName(stamp), path.join(iphoneDir, "Paseo.ipa"));
    }
  }
  return { pushed, results: Promise.all(jobs), iphone };
}

/** Release files under way: name to `{ tag, done }`, `done` being whether GitHub has it. */
const uploads = new Map();
function upload(job, tag, name, file) {
  const done = job.then(async ({ ok }) => {
    if (!ok || stopped) return false;
    // gh names an asset after its file, so the app gets its public name through a symlink.
    const link = path.join(logDir, "upload", name);
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(file, link);
    const sendArgs = ["release", "upload", tag, link, "--repo", REPO, "--clobber"];
    return (await build(`upload to ${tag}`, "gh", sendArgs)).ok;
  });
  uploads.set(name, { tag, done });
}

let builds = staged && {
  pushed: false,
  results: Promise.resolve(staged.results),
  iphone: staged.iphone && Promise.resolve(staged.iphone),
};
/** Whether what the builds made is wanted: main has the commit, or a later "build it" may. */
let kept = false;
/** Stops builds of a commit that will not be pushed. What they made goes on exit. */
async function discardBuilds() {
  if (builds === null) return;
  stopBuilds();
  await Promise.all([builds.results, builds.iphone]);
}
// A red check, a refused push, or fork-stage.mjs stopping a build made ahead: only logs stay.
process.on("exit", () => {
  if (kept || builds === null) return;
  for (const file of [macApp, macApp.replace(/tgz$/, "json"), stagedApk, iphoneDir]) {
    rmSync(file, { recursive: true, force: true });
  }
  if (staged?.iosRun || iosAhead) cancelIosRun(made.id);
  const sent = [...uploads].map(([name, { tag }]) => ({ tag, name }));
  deleteAssets([...sent, ...(staged?.assets ?? [])]);
});

async function pushMain() {
  const push = timer.run("push", () =>
    git(["push", "--quiet", "origin", "main"], { allowFail: true }),
  );
  kept = push.ok;
  if (push.ok) return;
  await discardBuilds();
  summary.push(`- Stopped: push to origin main refused (main moved?): ${push.err}`);
  finish(1);
}

/**
 * The end of --stage: writes the record a later "build it" takes. Returns the exit code; anything
 * short of a whole build is thrown away.
 */
async function saveStage({ commit, report, runUrl }) {
  const results = await builds.results;
  const iphone = await builds.iphone;
  const failed = results.filter((result) => !result.ok);
  if (!iphone.ok && !IPHONE_NOTES[iphone.code]) failed.push(iphone);
  if (failed.length > 0) {
    await discardBuilds();
    summary.push(`- Not kept: ${failed.map(({ name, logPath }) => `${name} (${logPath})`)}.`);
    return 1;
  }
  // An upload that failed is left out, so the publish step makes it again.
  const assets = [];
  for (const [name, { tag, done }] of uploads) if (await done) assets.push({ tag, name });
  if (iosAhead) assets.push({ tag: IOS_RELEASE_TAG, name: iosAssetName(stamp) });
  const ipa = path.join(iphoneDir, "Paseo.ipa");
  const base = git(["rev-parse", "origin/main"]).out;
  const older = readJson(STAGE_FILE);
  if (older) discardStage(older);
  kept = true;
  writeJson(STAGE_FILE, {
    // The second is the same build asked for without the PRs that conflict.
    keys: [key, stageKey({ base, prs: mergedPrs, open })],
    base,
    id: stamp,
    dir: logDir,
    commit,
    merged,
    skipped,
    report,
    results,
    iphone,
    iosRun: iosAhead,
    files: [macApp, macApp.replace(/tgz$/, "json"), stagedApk, ...(iphone.ok ? [ipa] : [])],
    assets,
  });
  writeJson(CHECKED_SET, { base, prs: mergedPrs, runUrl });
  summary.push("- Built ahead: ready for `build it` with exactly these PRs.");
  return 0;
}
if (merged.length > 0) summary.push(`- Merged: ${merged.join("; ")}.`);
for (const line of skipped) summary.push(`- Skipped ${line}.`);

// 4. One check, then push. The check runs on GitHub Actions (fork-check.yml) while fork-prepare runs
// here for the builds in step 5; any reason it cannot run there falls back to the local fork-check,
// as before. A merged tree that already passed there (fork-check-ahead.mjs checks it as PRs turn
// ready) is not checked again, and a check of it that still runs is joined. --no-e2e and --no-github
// check locally.
const changed = synced || last !== null;
const checkReport = path.join(logDir, "fork-check.md");
const useGithub = !args["no-e2e"] && !args["no-github"];
if (dryRun) {
  step("prepare", "node", ["scripts/fork-prepare.mjs", "--dry-run"]);
  let plan = "would run locally (no e2e)";
  if (!args["no-e2e"]) {
    plan = useGithub ? githubPlan() : "would run locally with e2e (--no-github)";
  }
  timer.record("fork-check", 0, plan);
  summary.push(`- Check: ${plan}.`);
} else if (staged) {
  timer.record("fork-check", 0, "passed when it was built ahead");
  summary.push("", staged.report, "");
  await pushMain();
} else if (!changed) {
  if (args.stage) finish(0);
  timer.record("fork-check", 0, "skipped: main unchanged since it was pushed");
  summary.push(
    `- Check: skipped, nothing merged; main ${startSha} was checked when it was pushed.`,
  );
} else {
  const mergedSha = git(["rev-parse", "HEAD"]).out;
  const githubStart = useGithub
    ? await startGithubCheck({
        root,
        repo,
        sha: mergedSha,
        // Nobody waits for a build made ahead, so its check makes way for the others.
        stamp: args.stage ? `ahead-${stamp}` : stamp,
        log,
        first: !args.stage,
      })
    : null;
  // The throwaway branch and a running check never outlive this process, whatever finish() does.
  if (githubStart?.kind === "started") process.on("exit", githubStart.handle.cleanup);
  // The check's typecheck covers these sources, so the package builds only write JavaScript.
  const noCheck = pathToFileURL(path.join(root, "scripts/tsc-no-check.mjs"));
  const prepareEnv = {
    ...process.env,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS} --import ${noCheck}`,
  };
  if (step("prepare", "node", ["scripts/fork-prepare.mjs"], prepareEnv) !== 0) {
    summary.push("- Stopped: fork-prepare failed (see above). Nothing pushed.");
    finish(1);
  }
  // GitHub checks, so this machine is free to build. A tree that passed earlier starts no check:
  // "build it" pushes right away and builds then. planBuilds' stop is reported after the push.
  const kind = githubStart?.kind;
  const early = kind === "started" || (args.stage && kind === "proven");
  if (early && !buildPlan.stop) builds = startBuilds({ pushed: false });

  let status = null;
  let report = null;
  let fallbackReason = githubStart?.kind === "fallback" ? githubStart.reason : null;
  if (githubStart?.kind === "proven") {
    // The pass covers every file; whether each merged PR has its feature file is in the history.
    status = step("fork-check (list)", "node", [
      "scripts/fork-check.mjs",
      "--job",
      "list",
      "--report",
      checkReport,
    ]);
    report =
      status === 0
        ? `## Fork check: PASS (already checked)\n\nThese exact files passed in ${githubStart.runUrl}`
        : readFileSync(checkReport, "utf8").trim();
  }
  if (githubStart?.kind === "started") {
    const waitStart = Date.now();
    const result = await waitGithubCheck(githubStart.handle, {
      features: loadFeatures(root),
      logDir,
      head: git(["log", "-1", "--format=%h %s"]).out,
    });
    timer.record("fork-check (GitHub)", (Date.now() - waitStart) / 1000, result.runUrl ?? "");
    if (args.stage && result.cancelled) {
      // Says nothing about the files, so the same list may be tried again.
      await discardBuilds();
      summary.push("- Not kept: the check was stopped. The next look starts over.");
      finish(RETRY_STAGE);
    }
    if (result.kind === "done") {
      status = result.ok ? 0 : 1;
      report = result.report.trim();
    } else {
      fallbackReason = result.reason;
    }
  }
  if (status === null && args.stage) {
    // The local check would load this machine for an hour that nobody asked for.
    await discardBuilds();
    summary.push(`- Not kept: GitHub did not check it (${fallbackReason}).`);
    finish(1);
  }
  if (status === null) {
    // The check needs this machine to itself.
    if (builds !== null) await Promise.all([builds.results, builds.iphone]);
    if (fallbackReason !== null) {
      log(`GitHub check not used: ${fallbackReason}; running the check here`);
      summary.push(`- Check: GitHub Actions not used (${fallbackReason}); ran the local check.`);
    }
    const checkArgs = ["scripts/fork-check.mjs", "--report", checkReport];
    // A failed unit check already means nothing is pushed; the e2e run would only add time.
    if (!args["no-e2e"]) checkArgs.push("--e2e", "--bail");
    status = step("fork-check", "node", checkArgs);
    report = existsSync(checkReport)
      ? readFileSync(checkReport, "utf8").trim()
      : `fork-check crashed (exit ${status}).`;
  }
  summary.push("", report, "");
  if (status !== 0) {
    await discardBuilds();
    summary.push(
      "- Stopped: the check failed, so nothing was pushed. Local main still has the merges." +
        " Find the PR that broke it, `git reset --hard origin/main`, and rerun without it" +
        " (set its handoff entry to blocked).",
    );
    finish(1);
  }
  if (args.stage) {
    const runUrl = githubStart.runUrl ?? githubStart.handle.runUrl;
    finish(await saveStage({ commit: mergedSha, report, runUrl }));
  }
  await pushMain();
}

/** What the GitHub step would do now, for a dry run: the same merge and the same lookup. */
function githubPlan() {
  const lookupStart = Date.now();
  const { sha } = planNextBuild({
    root,
    base: "origin/main",
    upstream: "upstream/main",
    prs: wouldMerge,
  });
  const tree = git(["rev-parse", `${sha}^{tree}`]).out;
  const { passed, going } = findTreeRuns({ repo, tree, log });
  const took = `looked up in ${((Date.now() - lookupStart) / 1000).toFixed(1)} s`;
  if (passed) return `skipped: these exact files passed in ${passed.url} (${took})`;
  if (going) return `would wait for the check of these exact files in ${going.url} (${took})`;
  return `would push fork-check/${stamp}, run ${GITHUB_CHECK_WORKFLOW} on GitHub (typecheck, lint, unit, e2e), delete the branch; local fork-check --e2e if GitHub cannot run it (no earlier check of these files, ${took})`;
}

const headSha = git(["rev-parse", "--short", "HEAD"]).out;
if ((changed || staged) && !dryRun) summary.push(`- Pushed: origin main is now ${headSha}.`);

// 5. Builds, when they did not start during the check.
if (buildPlan.stop && !staged) {
  summary.push(`- Builds not started: ${buildPlan.stop}`);
  finish(4);
}
const androidPlan = {
  skip: "skipped (--no-android)",
  parallel: "beside the desktop build",
  "after-desktop": `after the desktop build (the disk cannot hold both; that needs ${MIN_FREE_GB + ANDROID_MIN_FREE_GB} GB)`,
  "no-disk": `NOT built: it needs ${ANDROID_MIN_FREE_GB} GB free; run \`node scripts/fork-android-apk.mjs\` after freeing space`,
}[buildPlan.android];
const desktopPlan = process.platform === "linux" ? "desktop (Mac app tarball)" : "desktop";
summary.push(
  staged
    ? "- Builds: made ahead."
    : `- Builds: ${desktopPlan}, ${hosts.length > 0 ? `remote ${hosts.join(", ")}` : "no remote hosts"}; APK ${androidPlan}.`,
);
if (dryRun) {
  step("android (dry run)", "node", ["scripts/fork-android-apk.mjs", "--dry-run"]);
  finish(0);
}

builds ??= startBuilds({ pushed: true });
let results = await builds.results;
if (!builds.pushed) {
  // Now that main has the commit: other hosts can build it, and this machine's build becomes the
  // next one (the script finds it built and only links it).
  const failed = new Set(results.filter((result) => !result.ok).map((result) => result.name));
  const remotes = await Promise.all(
    hosts
      .map((host) => ({ host, name: `remote ${host}` }))
      .filter(({ name }) => !failed.has(name))
      .map(({ host, name }) =>
        build(host === "local" ? `${name} next` : name, "scripts/fork-remote-daemon.sh", [
          host,
          "build",
        ]),
      ),
  );
  results = [...results, ...remotes];
}

for (const result of results) {
  let detail = result.ok ? "ok" : "FAILED";
  if (result.name === "android" && result.code === 4) {
    detail = `not enough disk (needs ${ANDROID_MIN_FREE_GB} GB free); run \`node scripts/fork-android-apk.mjs\` after freeing space`;
  }
  if (result.name === "desktop" && result.ok && process.platform === "linux") {
    detail = `ok, Mac app ${macApp}`;
  }
  summary.push(`  - ${result.name}: ${detail} (log ${result.logPath})`);
}

// 6. The update feed.
const built = (name) => results.some((result) => result.name === name && result.ok);
let feedRecord = null;
try {
  feedRecord = await publishBuild({
    root,
    feedPath: defaultFeedPath(os.homedir()),
    id: made.id,
    builtAt: new Date().toISOString(),
    apk: built("android") ? stagedApk : null,
    apkCopy: path.join(made.dir, "Paseo-android-arm64.apk"),
    mac: built("desktop") && process.platform === "linux" ? macApp : null,
  });
  summary.push(
    feedRecord
      ? `- Update feed: phone ${feedRecord.phone ? "offered" : "not offered (no app change or no APK)"}, Mac ${feedRecord.mac ? "offered" : "not offered (no shipped change or no tarball)"}; ${feedRecord.changes.length} changes.`
      : "- Update feed: this main was already published; unchanged.",
  );
} catch (error) {
  summary.push(`- Update feed: NOT written: ${error instanceof Error ? error.message : error}`);
}
if (built("android")) {
  mkdirSync(path.dirname(apkPath), { recursive: true });
  renameSync(stagedApk, apkPath);
}

// 7 and 8 upload at the same time. A failure is one summary line and never fails the build.
/** Runs one publish script and returns `{ ok, why }`, `why` being its last line. */
async function publish(name, commandArgs, asset) {
  const sent = staged
    ? staged.assets.some((one) => one.name === asset)
    : await uploads.get(asset)?.done;
  const result = await build(name, "node", [...commandArgs, ...(sent ? ["--uploaded"] : [])]);
  const lastLine = readFileSync(result.logPath, "utf8").trim().split("\n").pop();
  return { ok: result.ok, why: `${lastLine}; see ${result.logPath}` };
}

// 7. The Mac app on GitHub, for Macs that cannot reach this host (docs/fork-updates.md).
async function publishMacApp() {
  if (!feedRecord?.mac || args["no-mac-publish"]) return null;
  const { ok, why } = await publish(
    "mac-publish",
    ["scripts/fork-mac-publish.mjs", "--build", made.id],
    macAssetName(made.id),
  );
  return ok
    ? `- Mac app on GitHub: published to the mac-updates release.`
    : `- Mac app on GitHub: NOT published (${why}).`;
}

// The APK on GitHub, for the phone's download manager (docs/fork-updates.md "Phone"). When it
// fails the record has no `phone.url`, so the phone downloads through the daemon.
async function publishApk() {
  if (!feedRecord?.phone || args["no-android-publish"]) return null;
  const { ok, why } = await publish(
    "android-publish",
    ["scripts/fork-android-publish.mjs", "--build", made.id],
    androidAssetName(made.id),
  );
  return ok
    ? `- APK on GitHub: published to the android-updates release.`
    : `- APK on GitHub: NOT published (${why}); phones download through the daemon.`;
}

// 8. The iPhone app on GitHub (docs/fork-updates.md "iPhone feed"): the one step 5 made, or a build
// on GitHub's Mac, which is only started here; its result is on its run page.
async function publishIphone() {
  if (!feedRecord || builds.iphone === null) return null;
  const iphone = await builds.iphone;
  if (iphone.code === 5) return `- iPhone app: ${IPHONE_NOTES[5]}; not built.`;
  const ipa = path.join(iphoneDir, "Paseo.ipa");
  const ahead = !iphone.ok && staged?.iosRun ? await fetchIphone(ipa) : "none";
  if (ahead === "running") {
    return `- iPhone app: started on GitHub Actions when it was built ahead (run "Fork iPhone IPA ${made.id}"); it is published when the run ends.`;
  }
  if (iphone.ok || ahead === "made") {
    const what = ["--ipa", ipa, "--build", made.id, "--sha", feedRecord.sha];
    const { ok, why } = await publish(
      "iphone-publish",
      ["scripts/fork-ios-publish.mjs", "publish", ...what],
      iosAssetName(made.id),
    );
    const how = iphone.ok ? "only JavaScript changed" : "built on GitHub Actions";
    return ok
      ? `- iPhone app: ${how}; published to the ios-updates release.`
      : `- iPhone app: NOT published (${why}).`;
  }
  const reason = readFileSync(iphone.logPath, "utf8").trim().split("\n").pop();
  const failure = startIosRun({ sha: feedRecord.sha, id: made.id });
  return failure === null
    ? `- iPhone app: build started on GitHub Actions (${IOS_IPA_WORKFLOW}, run "Fork iPhone IPA ${made.id}"): ${reason}`
    : `- iPhone app: NOT started (${failure}).`;
}

/**
 * The IPA GitHub built ahead. The run uploads it first and then looks whether main has the commit;
 * this looks for the file after the push. So one of the two always publishes it.
 */
async function fetchIphone(ipa) {
  mkdirSync(iphoneDir, { recursive: true });
  const what = ["--repo", REPO, "--pattern", iosAssetName(made.id)];
  const save = ["--output", ipa, "--clobber"];
  const [download] = await Promise.all([
    build("iphone-download", "gh", ["release", "download", IOS_RELEASE_TAG, ...what, ...save]),
    // Main has the commit now.
    build("iphone-branch", "gh", dropIosBranch(made.id)),
  ]);
  if (download.ok) return "made";
  const run = iosRun(made.id);
  return run !== null && run.status !== "completed" ? "running" : "none";
}

for (const line of await Promise.all([publishMacApp(), publishApk(), publishIphone()])) {
  if (line !== null) summary.push(line);
}
summary.push(
  "",
  `Next: update ~/git/paseo-HANDOFF.md, switch each remote host with \`scripts/fork-remote-daemon.sh <host> restart\`` +
    " (`local` for this machine; it switches once nothing on the host is working), and give the owner" +
    " the install steps (on the Mac: `scripts/fork-update.sh --install`).",
);
const noApk = !staged && buildPlan.android === "no-disk";
finish(results.every((result) => result.ok) && !noApk ? 0 : 1);
