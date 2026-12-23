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
//    contains upstream/main (the nightly schedule usually applied it). On sync conflicts the
//    build goes on without the sync.
// 3. Merge each PR with `git merge --no-ff origin/<branch> -m "Merge #N: <title>"`. Drafts, closed
//    PRs and conflicting ones are skipped and listed.
// 4. The check on the merged result: typecheck, lint, unit tests and e2e specs run on GitHub Actions
//    (fork-check-github.mjs, .github/workflows/fork-check.yml: the merged commit goes to a throwaway
//    branch fork-check/<time>, deleted afterwards) while fork-prepare runs here. A merged tree that
//    already passed there is not checked again. Actions off, the
//    workflow missing from main, GitHub unreachable or the run too slow fall back to the local
//    `fork-check --e2e`, and the summary says so. Main is pushed only when it passes; when it fails
//    nothing is pushed and the merges stay on local main for inspection.
// 5. Desktop build (fork-update.sh --build-only), remote daemon builds and the APK
//    (fork-android-apk.mjs) at the same time; the APK waits for the desktop build when the disk
//    cannot hold both. Nothing is installed and no daemon is restarted. On Linux the desktop build
//    is the Mac app tarball (fork-mac-app.mjs), written to the log dir for the Mac to fetch, and a
//    `local` line in ~/.paseo-fork-remotes builds this machine's own fork daemon.
// 6. The update feed (scripts/fork-updates-feed.mjs, docs/fork-updates.md): one record per built
//    main, so phones and Mac windows offer the build. Test-only builds publish no app.
// 7. A record that offers the Mac app also goes to the GitHub release `mac-updates`
//    (scripts/fork-mac-publish.mjs) for Macs that cannot reach this host. A failure is one
//    summary line, never a failed build. A record that offers the APK goes to the GitHub release
//    `android-updates` (scripts/fork-android-publish.mjs), where the phone downloads it with
//    Android's download manager; when that fails the phone downloads through the daemon.
// 8. A new feed record also starts the iPhone build on GitHub Actions (.github/workflows/
//    fork-ios-ipa.yml), which publishes to the `ios-updates` release when app files changed. The
//    build only starts it; a dispatch GitHub refuses is one summary line, never a failed build.
//
// Logs and the summary go to ~/.paseo-fork-build/<time>/. Exit codes: 0 pushed and every build
// passed, 1 something failed (see the summary), 4 not enough disk. When PASEO_FORK_BUILD_RESULT
// names a file, the exit code, merged PRs and skipped PRs are also written there as JSON.
// Agents do not run this directly; they start scripts/fork-build-bg.mjs, which runs it detached.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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
function step(name, command, commandArgs) {
  log(`${name}: ${command} ${commandArgs.join(" ")}`);
  return timer.run(name, () =>
    spawnSync(command, commandArgs, { cwd: root, stdio: ["ignore", 2, 2] }),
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
  if (step("prepare", "node", ["scripts/fork-prepare.mjs"]) !== 0) {
    summary.push("- Stopped: fork-prepare failed (see above). Nothing pushed.");
    finish(1);
  }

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

// 5. Builds.
const plan = planBuilds({ freeGb: freeGb(), android: !args["no-android"] });
if (plan.stop) {
  summary.push(`- Builds not started: ${plan.stop}`);
  finish(4);
}
const remotesFile = path.join(os.homedir(), ".paseo-fork-remotes");
const hosts = existsSync(remotesFile)
  ? readFileSync(remotesFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
  : [];
const androidPlan = {
  skip: "skipped (--no-android)",
  parallel: "beside the desktop build",
  "after-desktop": `after the desktop build (the disk cannot hold both; that needs ${MIN_FREE_GB + ANDROID_MIN_FREE_GB} GB)`,
  "no-disk": `NOT built: it needs ${ANDROID_MIN_FREE_GB} GB free; run \`node scripts/fork-android-apk.mjs\` after freeing space`,
}[plan.android];
const desktopPlan = process.platform === "linux" ? "desktop (Mac app tarball)" : "desktop";
summary.push(
  `- Builds: ${desktopPlan}, ${hosts.length > 0 ? `remote ${hosts.join(", ")}` : "no remote hosts"}; APK ${androidPlan}.`,
);
if (dryRun) {
  step("android (dry run)", "node", ["scripts/fork-android-apk.mjs", "--dry-run"]);
  finish(0);
}

const started = Date.now();
function build(name, command, commandArgs, env = {}) {
  const logPath = path.join(logDir, `${name.replaceAll(" ", "-")}.log`);
  const out = openSync(logPath, "w");
  const t = Date.now();
  log(`${name}: started (log ${logPath})`);
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["ignore", out, out],
    });
    child.on("close", (code) => {
      closeSync(out);
      const seconds = (Date.now() - t) / 1000;
      const note = `${code === 0 ? "ok" : `FAILED (exit ${code})`}, started at +${formatSeconds((t - started) / 1000)}`;
      timer.record(name, seconds, note);
      resolve({ name, ok: code === 0, code, logPath });
    });
  });
}

// On Linux the Mac app tarball goes beside this run's logs; the Mac's fork-update.sh fetches it.
// PASEO_FORK_BUILD_ID is baked into both apps, so each knows which feed record it is.
const desktop = build("desktop", "scripts/fork-update.sh", ["--build-only"], {
  PASEO_FORK_MAC_APP_OUT: logDir,
  PASEO_FORK_BUILD_ID: stamp,
});
const jobs = [
  desktop,
  ...hosts.map((host) => build(`remote ${host}`, "scripts/fork-remote-daemon.sh", [host, "build"])),
];
const apkPath = path.join(os.homedir(), "Downloads", "paseo-fork-main.apk");
const apk = () =>
  build("android", "node", ["scripts/fork-android-apk.mjs", "--out", apkPath], {
    PASEO_FORK_BUILD_ID: stamp,
  });
if (plan.android === "parallel") jobs.push(apk());
if (plan.android === "after-desktop") jobs.push(desktop.then(apk));
const results = await Promise.all(jobs);

for (const result of results) {
  let detail = result.ok ? "ok" : "FAILED";
  if (result.name === "android" && result.code === 4) {
    detail = `not enough disk (needs ${ANDROID_MIN_FREE_GB} GB free); run \`node scripts/fork-android-apk.mjs\` after freeing space`;
  }
  if (result.name === "desktop" && result.ok && process.platform === "linux") {
    detail = `ok, Mac app ${path.join(logDir, "Paseo-mac-arm64.tgz")}`;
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
    apk: built("android") ? apkPath : null,
    apkCopy: path.join(logDir, "Paseo-android-arm64.apk"),
    mac:
      built("desktop") && process.platform === "linux"
        ? path.join(logDir, "Paseo-mac-arm64.tgz")
        : null,
  });
  summary.push(
    feedRecord
      ? `- Update feed: phone ${feedRecord.phone ? "offered" : "not offered (no app change or no APK)"}, Mac ${feedRecord.mac ? "offered" : "not offered (no shipped change or no tarball)"}; ${feedRecord.changes.length} changes.`
      : "- Update feed: this main was already published; unchanged.",
  );
} catch (error) {
  summary.push(`- Update feed: NOT written: ${error instanceof Error ? error.message : error}`);
}

// 7. The Mac app on GitHub, for Macs that cannot reach this host (docs/fork-updates.md). A failure
// is one summary line and never fails the build.
if (feedRecord?.mac && !args["no-mac-publish"]) {
  const publishLog = path.join(logDir, "mac-publish.log");
  const published = spawnSync("node", ["scripts/fork-mac-publish.mjs", "--build", stamp], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  writeFileSync(publishLog, `${published.stdout ?? ""}${published.stderr ?? ""}`);
  summary.push(
    published.status === 0
      ? `- Mac app on GitHub: published to the mac-updates release.`
      : `- Mac app on GitHub: NOT published (${(published.stderr ?? "").trim().split("\n").pop() || published.error}); see ${publishLog}.`,
  );
}

// The APK on GitHub, for the phone's download manager (docs/fork-updates.md "Phone"). A failure is
// one summary line: the record has no `phone.url`, so the phone downloads through the daemon.
if (feedRecord?.phone && !args["no-android-publish"]) {
  const publishLog = path.join(logDir, "android-publish.log");
  const published = spawnSync("node", ["scripts/fork-android-publish.mjs", "--build", stamp], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  writeFileSync(publishLog, `${published.stdout ?? ""}${published.stderr ?? ""}`);
  summary.push(
    published.status === 0
      ? `- APK on GitHub: published to the android-updates release.`
      : `- APK on GitHub: NOT published (${(published.stderr ?? "").trim().split("\n").pop() || published.error}); phones download through the daemon; see ${publishLog}.`,
  );
}

// 8. The iPhone app on GitHub (docs/fork-updates.md "iPhone feed"). Only started here; the
// workflow skips the build when no app file changed, and its result is on its run page.
if (feedRecord && !args["no-ios"]) {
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
  summary.push(
    dispatch.status === 0
      ? `- iPhone app: build started on GitHub Actions (${IOS_IPA_WORKFLOW}, run "Fork iPhone IPA ${stamp}").`
      : `- iPhone app: NOT started (${dispatchFailureReason(`${dispatch.stderr ?? ""}${dispatch.error ?? ""}`, IOS_IPA_WORKFLOW)}).`,
  );
}
summary.push(
  "",
  `Next: update ~/git/paseo-HANDOFF.md, switch each remote host with \`scripts/fork-remote-daemon.sh <host> restart\`` +
    " (`local` for this machine; it switches once nothing on the host is working), and give the owner" +
    " the install steps (on the Mac: `scripts/fork-update.sh --install`).",
);
finish(results.every((result) => result.ok) && plan.android !== "no-disk" ? 0 : 1);
