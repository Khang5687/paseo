#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// "Build it" in one command, run in the main checkout on fork main. See "Build it" in CLAUDE.md.
//
//   node scripts/fork-build.mjs --pr 81 --pr 83   sync upstream, merge those PRs in that order,
//                                                 check once, push, then build everything
//   node scripts/fork-build.mjs                   no PRs: sync and build what main has
//   --no-e2e       check without the Playwright specs; everything runs on this machine
//   --no-github    check and build on this machine instead of on GitHub Actions
//   --no-android   skip the APK
//   --no-mac-publish   do not put the Mac app on the GitHub `mac-updates` release
//   --no-android-publish   do not put the APK on the GitHub `android-updates` release
//   --no-ios       do not start the iPhone build (fork-ios-ipa.yml) on GitHub Actions
//   --dry-run      say what would happen; merge, push and build nothing (any branch)
//
// 1. Free disk must be at least 8 GB.
// 2. Pull origin/main. Merge upstream through `fork-sync --no-check` unless main already
//    contains upstream/main (the nightly schedule usually applied it) or a quick test merge
//    conflicts. On sync conflicts the build goes on without the sync. When these PRs are already
//    built ahead on this main (fork-stage-lib.mjs), that build is used: main moves to its commit
//    and only the push and steps 6 to 8 are left. When GitHub still builds them, this build takes
//    over there.
// 3. Merge each PR with `git merge --no-ff origin/<branch> -m "Merge #N: <title>"`. Drafts, closed
//    PRs and conflicting ones are skipped and listed.
// 4. The check on the merged result: typecheck, lint, unit tests and e2e specs run on GitHub Actions
//    (fork-check-github.mjs, .github/workflows/fork-check.yml: the merged commit goes to a throwaway
//    branch fork-check/<time>, deleted afterwards). A merged tree that already passed there is not
//    checked again. Main is pushed only when it passes; when it fails, or GitHub cannot run it,
//    nothing is pushed and the merges stay on local main for inspection.
// 5. While the check runs GitHub also builds the apps (fork-apps.mjs, fork-apps.yml): the Mac app,
//    this machine's daemon (a `local` line in ~/.paseo-fork-remotes), the APK and the iPhone app.
//    Each is downloaded, signed and uploaded as soon as it is there, and stays in the log dir (the
//    daemon stays out of `next`) until the check is green and main is pushed; it is thrown away when
//    it is not. An APK with other native code is built on this machine as long as GitHub does not
//    have the two files it needs. Nothing is installed and no daemon is restarted. Other hosts build
//    their daemon after the push, since they fetch the commit from GitHub. With --no-github all of
//    it is built here after the push; the APK then waits for the Mac app when the disk cannot hold
//    both.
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
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  ANDROID_MIN_FREE_GB,
  createTimer,
  freeGb,
  checkoutProblem,
  gitRoot,
  IOS_IPA_WORKFLOW,
  MIN_FREE_GB,
  planBuilds,
  GITHUB_CHECK_WORKFLOW,
} from "./fork-build-lib.mjs";
import { androidAssetName } from "./fork-android-publish.mjs";
import {
  appFiles,
  APPS_WORKFLOW,
  dropApps,
  IPHONE_NOTES,
  planApps,
  startApps,
  takeApps,
  uploadApps,
} from "./fork-apps.mjs";
import {
  findTreeRuns,
  planNextBuild,
  startGithubCheck,
  waitGithubCheck,
} from "./fork-check-github.mjs";
import { IOS_RELEASE_TAG, iosAssetName } from "./fork-ios-publish.mjs";
import { createJobs, createUploads } from "./fork-jobs.mjs";
import { loadFeatures } from "./fork-lib.mjs";
import { macAssetName } from "./fork-mac-publish.mjs";
import { REPO } from "./fork-release-lib.mjs";
import {
  cancelIosRun,
  dropIosBranch,
  deleteAssets,
  forkHosts,
  iosRun,
  openPrs,
  readJson,
  skipReason,
  STAGE_FILE,
  STAGE_TRY_FILE,
  stageKey,
  startIosRun,
  takeStage,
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
  },
});
const dryRun = args["dry-run"];
const useGithub = !args["no-e2e"] && !args["no-github"];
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
const problem = checkoutProblem(root);
if (problem) {
  if (!dryRun) {
    summary.push(`- Stopped: ${problem}`);
    finish(1);
  }
  summary.push(`- ${problem} (dry run continues).`);
}
timer.run("fetch", () => git(["fetch", "--quiet", "--multiple", "--jobs=2", "origin", "upstream"]));
if (!dryRun) git(["merge", "--quiet", "--ff-only", "origin/main"]);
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
const { staged = null, going = null } = dryRun
  ? {}
  : await takeStage({ key: whole ? key : null, log });
const early = staged ?? going;
if (dryRun && readJson(STAGE_FILE)?.key === key) {
  summary.push("- Built ahead: these PRs are ready made; a real run only publishes them.");
} else if (dryRun && readJson(STAGE_TRY_FILE)?.key === key) {
  summary.push("- Built ahead: GitHub is building these PRs already; a real run takes over.");
}

let synced = false;
const incoming = Number(
  git(["rev-list", "--count", `${early?.commit ?? "origin/main"}..upstream/main`]).out,
);
if (early) {
  git(["merge", "--quiet", "--ff-only", early.commit]);
  merged.push(...early.merged);
  summary.push(
    `- Built ahead: ${staged ? "merged, checked and built" : "merged, and GitHub was building it"} before you asked.` +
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
for (const pr of early ? [] : prs) {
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
  last = `#${pr}`;
}

// 5. The builds, defined here because they start during the check when GitHub runs it.
const buildPlan = planBuilds({ freeGb: freeGb(), android: !args["no-android"] });
const hosts = forkHosts();
/** The id baked into the apps and where they are: this run's, or those of the build made ahead. */
const made = { id: early?.id ?? stamp, dir: path.join(path.dirname(logDir), early?.id ?? stamp) };
const { mac: macApp, macMeta, apk: stagedApk, iphoneDir, ipa } = appFiles(made.dir);
const apkPath = path.join(os.homedir(), "Downloads", "paseo-fork-main.apk");
const jobs = createJobs({ root, logDir, timer, log });
const { build } = jobs;
const uploads = createUploads({ jobs, logDir });
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));

/** Whether an Android emulator runs: with one, this machine has no memory for a whole APK build. */
function emulatorRuns() {
  return readdirSync("/proc").some((pid) => {
    try {
      return /\/emulator\/qemu\/.*qemu-system/.test(readlinkSync(`/proc/${pid}/exe`));
    } catch {
      return false;
    }
  });
}

/** Builds the whole APK on this machine: alone in the `heavy` line, and never beside an emulator. */
async function buildApkHere() {
  const deadline = Date.now() + 30 * 60_000;
  while (emulatorRuns()) {
    if (jobs.isStopped() || Date.now() > deadline) {
      const reason = "NOT built: an Android emulator ran on this machine for 30 minutes";
      return { name: "android", ok: false, code: null, reason };
    }
    await sleep(15_000);
  }
  const apk = ["node", "scripts/fork-android-apk.mjs", "--full", "--out", stagedApk];
  return build("android", "heavy", apk, { env: { PASEO_FORK_BUILD_ID: made.id } });
}

/** Has GitHub build every app of HEAD, and finishes each here. Ends this build when it cannot. */
async function startBuildsOnGithub() {
  let run = going;
  if (run === null) {
    const wanted = { android: !args["no-android"], ios: !args["no-ios"] };
    const plan = timer.run("plan the builds", () => planApps({ root, hosts, ...wanted }));
    const sha = git(["rev-parse", "HEAD"]).out;
    run = await startApps({ root, sha, id: made.id, apps: plan.apps, log });
    if (run.problem) {
      summary.push(
        `- Stopped: GitHub could not build the apps (${run.problem}). Nothing was pushed; local` +
          " main still has the merges. `git reset --hard origin/main` and rerun later, or with" +
          " `--no-github` to check and build on this machine.",
      );
      finish(1);
    }
    run.plan = plan;
  }
  const { runId, runUrl, plan } = run;
  const which = plan.androidReason ? `; Android: ${plan.androidReason}` : "";
  summary.push(`- Builds: ${plan.apps.join(", ")} in ${runUrl}${which}.`);
  mkdirSync(made.dir, { recursive: true });
  const apps = takeApps({ jobs, runId, id: made.id, plan, dir: made.dir });
  // Code 6: the JavaScript came with other images, which only a whole build can take in.
  if (plan.android === "here") apps.android = buildApkHere();
  else apps.android &&= apps.android.then((done) => (done.code === 6 ? buildApkHere() : done));
  // No feed names an app until the publish step, and a red check deletes it again.
  const record = planRecord({ root, feed: readFeed(defaultFeedPath(os.homedir())) });
  const wanted = {
    mac: record.mac && !args["no-mac-publish"],
    phone: record.phone && !args["no-android-publish"],
  };
  uploadApps({ uploads, apps, wanted, id: made.id, dir: made.dir });
  const results = Promise.all([apps.desktop, apps.android, apps.daemon].filter(Boolean));
  return { runId, pushed: false, results, iphone: apps.iphone };
}

/** Builds everything of the pushed HEAD on this machine. */
function startBuildsHere() {
  // On Linux the Mac app tarball goes beside this run's logs; the Mac's fork-update.sh fetches it
  // and takes only builds of a pushed main. PASEO_FORK_BUILD_ID is baked into the apps, so each
  // knows which feed record it is.
  const id = { PASEO_FORK_BUILD_ID: made.id };
  const desktop = build("desktop", "scripts/fork-update.sh", ["--build-only"], {
    env: { ...id, PASEO_FORK_MAC_APP_OUT: made.dir },
  });
  const apk = () =>
    build("android", "node", ["scripts/fork-android-apk.mjs", "--out", stagedApk], { env: id });
  const all = [desktop];
  if (buildPlan.android === "parallel") all.push(apk());
  if (buildPlan.android === "after-desktop") all.push(desktop.then(apk));
  for (const host of hosts) {
    all.push(build(`remote ${host}`, "scripts/fork-remote-daemon.sh", [host, "build"]));
  }
  const iphone = args["no-ios"]
    ? null
    : build("iphone", "node", ["scripts/fork-ios-ipa.mjs", "--out", iphoneDir], {
        env: id,
        notes: IPHONE_NOTES,
      });
  return { pushed: true, results: Promise.all(all), iphone };
}

/** What was made ahead, with the one app GitHub could not make built now. */
function stagedBuilds() {
  const apk = staged.apkHere ? [buildApkHere()] : [];
  return {
    pushed: false,
    results: Promise.all([...staged.results, ...apk]),
    iphone: Promise.resolve(staged.iphone),
  };
}
let builds = null;
/** Whether what the builds made is wanted: main has the commit. */
let kept = false;
/** Stops builds of a commit that will not be pushed. What they made goes on exit. */
async function discardBuilds() {
  if (builds === null) return;
  jobs.stop();
  await Promise.all([builds.results, builds.iphone]);
}
// A red check or a refused push: only logs stay.
process.on("exit", () => {
  if (builds?.runId) dropApps({ id: made.id, runId: kept ? null : builds.runId });
  if (kept || (builds === null && early === null)) return;
  for (const file of [macApp, macMeta, stagedApk, iphoneDir]) {
    rmSync(file, { recursive: true, force: true });
  }
  if (early?.iosRun) cancelIosRun(made.id);
  deleteAssets([...uploads.all(), ...(staged?.assets ?? [])]);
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

if (merged.length > 0) summary.push(`- Merged: ${merged.join("; ")}.`);
for (const line of skipped) summary.push(`- Skipped ${line}.`);

// 4. One check, then push. The check runs on GitHub Actions (fork-check.yml) while GitHub builds the
// apps for step 5. A merged tree that already passed there (fork-check-ahead.mjs checks it as PRs
// turn ready) is not checked again, and a check of it that still runs is joined. --no-e2e and
// --no-github check locally.
const changed = synced || last !== null || going !== null;
const checkReport = path.join(logDir, "fork-check.md");
if (dryRun) {
  let plan = "would run locally (no e2e)";
  if (!args["no-e2e"]) {
    plan = useGithub ? await githubPlan() : "would run locally with e2e (--no-github)";
  }
  timer.record("fork-check", 0, plan);
  summary.push(`- Check: ${plan}.`);
} else if (staged) {
  timer.record("fork-check", 0, "passed when it was built ahead");
  summary.push("", staged.report, "");
  await pushMain();
  builds = stagedBuilds();
} else if (!changed) {
  timer.record("fork-check", 0, "skipped: main unchanged since it was pushed");
  summary.push(
    `- Check: skipped, nothing merged; main ${startSha} was checked when it was pushed.`,
  );
  kept = true;
} else if (useGithub) {
  const githubStart = await startGithubCheck({
    root,
    repo,
    sha: git(["rev-parse", "HEAD"]).out,
    stamp,
    log,
    first: true,
  });
  // The throwaway branch and a running check never outlive this process, whatever finish() does.
  if (githubStart.kind === "started") process.on("exit", githubStart.handle.cleanup);
  if (githubStart.kind !== "fallback") builds = await startBuildsOnGithub();

  let status = null;
  let report = null;
  let away = githubStart.kind === "fallback" ? githubStart.reason : null;
  if (githubStart.kind === "proven") {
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
  if (githubStart.kind === "started") {
    const waitStart = Date.now();
    const result = await waitGithubCheck(githubStart.handle, {
      features: loadFeatures(root),
      logDir,
      head: git(["log", "-1", "--format=%h %s"]).out,
    });
    timer.record("fork-check (GitHub)", (Date.now() - waitStart) / 1000, result.runUrl ?? "");
    if (result.cancelled) {
      away = `somebody stopped its run, ${result.runUrl}`;
    } else if (result.kind === "done") {
      status = result.ok ? 0 : 1;
      report = result.report.trim();
    } else {
      away = result.reason;
    }
  }
  if (status === null) {
    await discardBuilds();
    summary.push(
      `- Stopped: GitHub could not check it (${away}). Nothing was pushed; local main still has the` +
        " merges. `git reset --hard origin/main` and rerun later, or with `--no-github` to check and" +
        " build on this machine (it needs about 14 GB of memory).",
    );
    finish(1);
  }
  await endCheck({ status, report });
} else {
  if (step("prepare", "node", ["scripts/fork-prepare.mjs"]) !== 0) {
    summary.push("- Stopped: fork-prepare failed (see above). Nothing pushed.");
    finish(1);
  }
  const checkArgs = ["scripts/fork-check.mjs", "--report", checkReport];
  // A failed unit check already means nothing is pushed; the e2e run would only add time.
  if (!args["no-e2e"]) checkArgs.push("--e2e", "--bail");
  const status = step("fork-check", "node", checkArgs);
  const report = existsSync(checkReport)
    ? readFileSync(checkReport, "utf8").trim()
    : `fork-check crashed (exit ${status}).`;
  await endCheck({ status, report });
}

/** Pushes a merge that passed; ends the build on one that did not. */
async function endCheck({ status, report }) {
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
  await pushMain();
}

/** What the GitHub step would do now, for a dry run: the same merge and the same lookup. */
async function githubPlan() {
  const lookupStart = Date.now();
  const { sha } = planNextBuild({
    root,
    base: "origin/main",
    upstream: "upstream/main",
    prs: wouldMerge,
  });
  const tree = git(["rev-parse", `${sha}^{tree}`]).out;
  const { passed, going: joined } = await findTreeRuns({ repo, tree, log });
  const took = `looked up in ${((Date.now() - lookupStart) / 1000).toFixed(1)} s`;
  if (passed) return `skipped: these exact files passed in ${passed.url} (${took})`;
  if (joined) return `would wait for the check of these exact files in ${joined.url} (${took})`;
  return `would push fork-check/${stamp}, run ${GITHUB_CHECK_WORKFLOW} on GitHub (typecheck, lint, unit, e2e), delete the branch (no earlier check of these files, ${took})`;
}

const headSha = git(["rev-parse", "--short", "HEAD"]).out;
if ((changed || staged) && !dryRun) summary.push(`- Pushed: origin main is now ${headSha}.`);

// 5. Builds, when they did not start during the check.
if (!useGithub) {
  if (buildPlan.stop) {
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
    `- Builds: ${desktopPlan}, ${hosts.length > 0 ? `remote ${hosts.join(", ")}` : "no remote hosts"}; APK ${androidPlan}.`,
  );
}
if (dryRun) {
  if (useGithub) {
    const plan = planApps({ root, hosts });
    const here = plan.android === "here" ? "; the whole APK on this machine" : "";
    summary.push(
      `- Builds, for this checkout as it is: ${plan.apps.join(", ")} on GitHub (${APPS_WORKFLOW})${here}. Android: ${plan.androidReason}. iPhone: ${plan.ios.reason}.`,
    );
  }
  finish(0);
}

builds ??= useGithub ? await startBuildsOnGithub() : startBuildsHere();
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
  let detail = result.ok ? "ok" : (result.reason ?? "FAILED");
  if (result.name === "android" && result.code === 4) {
    detail = `not enough disk (needs ${ANDROID_MIN_FREE_GB} GB free); run \`node scripts/fork-android-apk.mjs\` after freeing space`;
  }
  if (result.name === "desktop" && result.ok && process.platform === "linux") {
    detail = `ok, Mac app ${macApp}`;
  }
  summary.push(`  - ${result.name}: ${detail}${result.logPath ? ` (log ${result.logPath})` : ""}`);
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
    : await uploads.isSent(asset);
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
  const ahead = !iphone.ok && early?.iosRun ? await fetchIphone() : "none";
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
  const reason = iphone.reason ?? readFileSync(iphone.logPath, "utf8").trim().split("\n").pop();
  const failure = startIosRun({ root, sha: feedRecord.sha, id: made.id });
  return failure === null
    ? `- iPhone app: build started on GitHub Actions (${IOS_IPA_WORKFLOW}, run "Fork iPhone IPA ${made.id}"): ${reason}`
    : `- iPhone app: NOT started (${failure}).`;
}

/**
 * The IPA GitHub built ahead. The run uploads it first and then looks whether main has the commit;
 * this looks for the file after the push. So one of the two always publishes it.
 */
async function fetchIphone() {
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
const noApk = !useGithub && buildPlan.android === "no-disk";
finish(results.every((result) => result.ok) && !noApk ? 0 : 1);
