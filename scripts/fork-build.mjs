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
//
// 1. Free disk must be at least 8 GB.
// 2. Pull origin/main. Merge upstream through `fork-sync --no-check` unless main already
//    contains upstream/main (the nightly schedule usually applied it) or a quick test merge
//    conflicts. On sync conflicts the build goes on without the sync.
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
} from "./fork-build-lib.mjs";
import {
  findTreeRuns,
  planNextBuild,
  startGithubCheck,
  waitGithubCheck,
} from "./fork-check-github.mjs";
import { loadFeatures } from "./fork-lib.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { defaultFeedPath, publishBuild } from "./fork-updates-feed.mjs";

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
timer.run("fetch", () => {
  git(["fetch", "--quiet", "origin"]);
  git(["fetch", "--quiet", "upstream"]);
});
if (!dryRun) git(["merge", "--quiet", "--ff-only", "origin/main"]);
if (!dryRun && git(["rev-parse", "HEAD"]).out !== git(["rev-parse", "origin/main"]).out) {
  summary.push(
    "- Stopped: local main has commits that are not on origin/main (a failed earlier run?)." +
      " Look at them, then `git reset --hard origin/main` and rerun.",
  );
  finish(1);
}
const startSha = git(["rev-parse", "--short", "origin/main"]).out;

let synced = false;
const incoming = Number(git(["rev-list", "--count", "origin/main..upstream/main"]).out);
if (incoming === 0) {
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
const originUrl = git(["remote", "get-url", "origin"]).out;
const repo = /github\.com[:/](.+?)(\.git)?$/.exec(originUrl)?.[1];
let last = synced ? "the upstream sync" : null;
const wouldMerge = [];
for (const pr of prs) {
  const view = spawnSync(
    "gh",
    [
      "pr",
      "view",
      String(pr),
      "--repo",
      repo,
      "--json",
      "title,headRefName,baseRefName,isDraft,state,mergeable",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (view.status !== 0) {
    skipped.push(`#${pr}: gh pr view failed: ${view.stderr.trim()}`);
    continue;
  }
  const info = JSON.parse(view.stdout);
  let reason = null;
  if (info.state !== "OPEN") reason = info.state.toLowerCase();
  else if (info.isDraft) reason = "draft";
  else if (info.baseRefName !== "main") reason = `targets ${info.baseRefName}, not main`;
  else if (info.mergeable === "CONFLICTING") reason = "GitHub reports CONFLICTING";
  if (reason) {
    skipped.push(`#${pr} ${info.headRefName}: ${reason}`);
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
const remotesFile = path.join(os.homedir(), ".paseo-fork-remotes");
const hosts = existsSync(remotesFile)
  ? readFileSync(remotesFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
  : [];
const macApp = path.join(logDir, "Paseo-mac-arm64.tgz");
const apkPath = path.join(os.homedir(), "Downloads", "paseo-fork-main.apk");
const stagedApk = path.join(logDir, "android.apk");
const iphoneDir = path.join(logDir, "iphone");
// fork-ios-ipa.mjs's exit codes that are answers, not failures.
const IPHONE_NOTES = { 5: "no phone file changed", 6: "needs a full build on GitHub" };

let buildsStarted = 0;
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
  if (buildPlan.android === "parallel") jobs.push(apk());
  if (buildPlan.android === "after-desktop") jobs.push(desktop.then(apk));
  // An unpushed commit exists only here, so only this machine's daemon can be built from it.
  for (const host of pushed ? hosts : hosts.filter((name) => name === "local")) {
    const head = pushed ? [] : ["--head"];
    jobs.push(build(`remote ${host}`, "scripts/fork-remote-daemon.sh", [host, "build", ...head]));
  }
  const iphone = args["no-ios"]
    ? null
    : build("iphone", "node", ["scripts/fork-ios-ipa.mjs", "--out", iphoneDir], {
        env: id,
        notes: IPHONE_NOTES,
      });
  return { pushed, results: Promise.all(jobs), iphone };
}

let builds = null;
/** Stops builds of a commit that will not be pushed and deletes what they made. */
async function discardBuilds() {
  if (builds === null) return;
  stopBuilds();
  await Promise.all([builds.results, builds.iphone]);
  for (const file of [macApp, macApp.replace(/tgz$/, "json"), stagedApk, iphoneDir]) {
    rmSync(file, { recursive: true, force: true });
  }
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
} else if (!changed) {
  timer.record("fork-check", 0, "skipped: main unchanged since it was pushed");
  summary.push(
    `- Check: skipped, nothing merged; main ${startSha} was checked when it was pushed.`,
  );
} else {
  const mergedSha = git(["rev-parse", "HEAD"]).out;
  const githubStart = useGithub
    ? await startGithubCheck({ root, repo, sha: mergedSha, stamp, log, first: true })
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
  // GitHub checks, so this machine is free to build. planBuilds' stop is reported after the push.
  if (githubStart?.kind === "started" && !buildPlan.stop) builds = startBuilds({ pushed: false });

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
    if (result.kind === "done") {
      status = result.ok ? 0 : 1;
      report = result.report.trim();
    } else {
      fallbackReason = result.reason;
    }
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
  const push = timer.run("push", () =>
    git(["push", "--quiet", "origin", "main"], { allowFail: true }),
  );
  if (!push.ok) {
    await discardBuilds();
    summary.push(`- Stopped: push to origin main refused (main moved?): ${push.err}`);
    finish(1);
  }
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
if (changed && !dryRun) summary.push(`- Pushed: origin main is now ${headSha}.`);

// 5. Builds, when they did not start during the check.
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
    id: stamp,
    builtAt: new Date().toISOString(),
    apk: built("android") ? stagedApk : null,
    apkCopy: path.join(logDir, "Paseo-android-arm64.apk"),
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
async function publish(name, commandArgs) {
  const result = await build(name, "node", commandArgs);
  const lastLine = readFileSync(result.logPath, "utf8").trim().split("\n").pop();
  return { ok: result.ok, why: `${lastLine}; see ${result.logPath}` };
}

// 7. The Mac app on GitHub, for Macs that cannot reach this host (docs/fork-updates.md).
async function publishMacApp() {
  if (!feedRecord?.mac || args["no-mac-publish"]) return null;
  const { ok, why } = await publish("mac-publish", [
    "scripts/fork-mac-publish.mjs",
    "--build",
    stamp,
  ]);
  return ok
    ? `- Mac app on GitHub: published to the mac-updates release.`
    : `- Mac app on GitHub: NOT published (${why}).`;
}

// The APK on GitHub, for the phone's download manager (docs/fork-updates.md "Phone"). When it
// fails the record has no `phone.url`, so the phone downloads through the daemon.
async function publishApk() {
  if (!feedRecord?.phone || args["no-android-publish"]) return null;
  const { ok, why } = await publish("android-publish", [
    "scripts/fork-android-publish.mjs",
    "--build",
    stamp,
  ]);
  return ok
    ? `- APK on GitHub: published to the android-updates release.`
    : `- APK on GitHub: NOT published (${why}); phones download through the daemon.`;
}

// 8. The iPhone app on GitHub (docs/fork-updates.md "iPhone feed"): the one step 5 made, or a build
// on GitHub's Mac, which is only started here; its result is on its run page.
async function publishIphone() {
  if (!feedRecord || builds.iphone === null) return null;
  const made = await builds.iphone;
  if (made.code === 5) return `- iPhone app: ${IPHONE_NOTES[5]}; not built.`;
  if (made.ok) {
    const { ok, why } = await publish("iphone-publish", [
      "scripts/fork-ios-publish.mjs",
      "publish",
      "--ipa",
      path.join(iphoneDir, "Paseo.ipa"),
      "--info",
      path.join(iphoneDir, "info.json"),
      "--build",
      stamp,
      "--sha",
      feedRecord.sha,
    ]);
    return ok
      ? `- iPhone app: only JavaScript changed; published to the ios-updates release.`
      : `- iPhone app: NOT published (${why}).`;
  }
  const reason = readFileSync(made.logPath, "utf8").trim().split("\n").pop();
  const dispatch = spawnSync(
    "gh",
    [
      "workflow",
      "run",
      IOS_IPA_WORKFLOW,
      "--repo",
      REPO,
      "--ref",
      "main",
      "-f",
      `sha=${feedRecord.sha}`,
      "-f",
      `build=${stamp}`,
    ],
    { cwd: root, encoding: "utf8" },
  );
  return dispatch.status === 0
    ? `- iPhone app: build started on GitHub Actions (${IOS_IPA_WORKFLOW}, run "Fork iPhone IPA ${stamp}"): ${reason}`
    : `- iPhone app: NOT started (${dispatchFailureReason(`${dispatch.stderr ?? ""}${dispatch.error ?? ""}`, IOS_IPA_WORKFLOW)}).`;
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
finish(results.every((result) => result.ok) && buildPlan.android !== "no-disk" ? 0 : 1);
