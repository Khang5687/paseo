#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Runs typecheck, lint, and every test listed in scripts/fork-features/<N>.json, then reports
// which fork PRs pass. See "Fork features and fork-check" in CLAUDE.md.
//
//   node scripts/fork-check.mjs                  typecheck + lint + unit tests
//   node scripts/fork-check.mjs --e2e            also the Playwright specs (starts Metro + daemon),
//                                                beside the static and unit steps
//   node scripts/fork-check.mjs --e2e --bail     run the specs after, and only if, those pass
//   node scripts/fork-check.mjs --e2e-workers 2  Playwright workers (default: from free memory;
//                                                E2E_WORKERS works too)
//   node scripts/fork-check.mjs --pr 55 --pr 58  only those features' tests
//   node scripts/fork-check.mjs --no-static      skip typecheck and lint
//   node scripts/fork-check.mjs --report <file>  also write the Markdown report there
//   node scripts/fork-check.mjs --results <file> also write per-file pass/fail as JSON (the GitHub
//                                                jobs upload it; fork-build merges them)
//   node scripts/fork-check.mjs --job static     one part of the check, for the GitHub jobs that run
//                      --job "unit 2/5"          it side by side: static is typecheck, lint, the
//                      --job "e2e 3/14"          feature list and, when our Android code differs from
//                                                origin/main, its compile; unit and e2e are one slice
//                                                of the test files, split by how long each took
//                                                before (FORK_CHECK_TIMES, JSON of file to seconds)
//                      --job desktop             the desktop app's own end-to-end tests, for the
//                                                weekly run (needs xvfb and the Electron web app in
//                                                E2E_WEB_DIST_DIR)
//   node scripts/fork-check.mjs --job list       only the feature list, which reads the merge history
//   node scripts/fork-check.mjs --shard 3/8      the same as --job "e2e 3/8"
//   node scripts/fork-check.mjs --all            every unit, browser, daemon and CLI test of the
//                                                repo, listed or not (with --job "unit 2/8" on
//                                                GitHub); a --job "e2e 1/4" then takes the specs
//                                                no PR lists
//
// Workspace declarations must be built first (npm run build:server && npm run build:plugin).
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { waitForTurn } from "./fork-heavy.mjs";
import {
  androidCompileErrors,
  androidCompileTasks,
  everyTestFile,
  featureVerdicts,
  loadFeatures,
  memAvailableGb,
  mergedForkPrs,
  pickE2eWorkers,
  planShards,
  planTestRuns,
  playwrightFileResults,
  playwrightFileSeconds,
  playwrightRetried,
  touchesAndroidCode,
  unlistedSpecs,
  validateFeatures,
  vitestFailure,
  vitestFileResults,
  vitestFileSeconds,
} from "./fork-lib.mjs";

const { values: args } = parseArgs({
  options: {
    e2e: { type: "boolean", default: false },
    "e2e-workers": { type: "string" },
    "no-static": { type: "boolean", default: false },
    bail: { type: "boolean", default: false },
    pr: { type: "string", multiple: true, default: [] },
    report: { type: "string" },
    results: { type: "string" },
    job: { type: "string" },
    shard: { type: "string" },
    all: { type: "boolean", default: false },
  },
});

/** `--job`: which part of the check this machine runs. Null runs everything the other flags ask for. */
function parseJob(text) {
  if (text === undefined) return null;
  if (["static", "list", "desktop"].includes(text)) return { name: text, kind: text };
  const [, kind, index, count] = /^(unit|e2e) ([1-9]\d*)\/([1-9]\d*)$/.exec(text) ?? [];
  if (kind === undefined || Number(index) > Number(count)) {
    throw new Error(
      `--job must look like static, list, desktop, "unit 2/5" or "e2e 3/14", got "${text}"`,
    );
  }
  return { name: text, kind, index: Number(index), count: Number(count) };
}
const job = parseJob(args.shard === undefined ? args.job : `e2e ${args.shard}`);
if (job?.kind !== "list") waitForTurn();

// A file nobody has timed yet: about what a middling one of its kind takes.
const UNTIMED_SECONDS = { unit: 1, e2e: 30 };
const times = JSON.parse(process.env.FORK_CHECK_TIMES || "{}");
const jobFiles = (files) =>
  planShards(files, times, job.count, UNTIMED_SECONDS[job.kind])[job.index - 1];

const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
const logDir = path.join(os.tmpdir(), `fork-check-${Date.now()}`);
mkdirSync(logDir, { recursive: true });
const progress = (message) => process.stderr.write(`[fork-check] ${message}\n`);

// Test terminals run the user's real rc files. A .bashrc that attaches to tmux when it sees an
// SSH session (common on a build host) would put every test terminal into the user's live tmux
// session and type the tests' input there, so the checks never see an SSH session.
const SSH_SESSION_VARS = new Set(["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]);
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !SSH_SESSION_VARS.has(key)),
);

// Output goes straight to the log file, so a long step (the e2e run) can be followed with tail -f.
// Async so the e2e step can run beside the static and unit steps.
function run(name, command, commandArgs, { cwd = ".", env = {} } = {}) {
  const logPath = path.join(logDir, `${name}.log`);
  const started = Date.now();
  progress(`${name}: ${command} ${commandArgs.join(" ").slice(0, 160)}`);
  const log = openSync(logPath, "w");
  const child = spawn(command, commandArgs, {
    cwd: path.join(root, cwd),
    env: { ...baseEnv, ...env },
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  return new Promise((resolve) => {
    const finish = (status) => {
      const seconds = Math.round((Date.now() - started) / 1000);
      progress(`${name}: exit ${status} in ${seconds}s (log ${logPath})`);
      resolve({ ok: status === 0, logPath, seconds });
    };
    child.once("error", () => finish("error"));
    child.once("close", finish);
  });
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

const allFeatures = loadFeatures(root);
const selected = args.pr.length > 0 ? new Set(args.pr.map(Number)) : null;
const features = selected ? allFeatures.filter((f) => selected.has(f.pr)) : allFeatures;

const mergedPrs = (() => {
  const log = spawnSync(
    "git",
    ["log", "--first-parent", "--merges", "--format=%s", "HEAD", "--not", "upstream/main"],
    { cwd: root, encoding: "utf8" },
  );
  if (log.status !== 0) {
    progress("upstream/main not found; skipping the every-merged-PR-is-listed check");
    return [];
  }
  return selected ? [] : mergedForkPrs(log.stdout);
})();
const listErrors =
  job === null || job.kind === "static" || job.kind === "list"
    ? validateFeatures(features, {
        exists: (file) => existsSync(path.join(root, file)),
        mergedPrs,
      })
    : [];

const staticResults = [];
const results = new Map();
// What each file took, for the next check's split.
const fileSeconds = new Map();
// Files that failed, then passed when rerun alone. A nightly run shares the machine with
// whatever else is going on, and timing-sensitive tests fail under load.
const flaky = [];
const active = features.filter((f) => f.retired === undefined);
const listedFiles = (field) =>
  [...new Set(active.flatMap((f) => f[field] ?? []))].filter((f) => existsSync(path.join(root, f)));

const unitFiles = () => {
  const listed = listedFiles("tests");
  return args.all ? everyTestFile(gitLines("ls-files"), listed) : listed;
};
const specFiles = () => {
  const listed = listedFiles("e2e");
  return args.all ? unlistedSpecs(gitLines("ls-files"), listed) : listed;
};
const isNodeTest = (file) =>
  file.endsWith(".mjs") &&
  /from ["']node:test["']/.test(readFileSync(path.join(root, file), "utf8"));

// The browser binary lives outside node_modules (~/.cache/ms-playwright) and npm ci does not
// fetch it; without it every browser test fails at launch. A no-op when this version is installed.
let browserInstall = null;
function installBrowser() {
  browserInstall ??= run("playwright-install", "npx", ["playwright", "install", "chromium"], {
    cwd: "packages/app",
  });
  return browserInstall;
}

async function staticStep() {
  if (args["no-static"]) return;
  // Expo writes the typed route list to this gitignored file whenever Metro starts, and nothing
  // refreshes it before typecheck. A list from an older checkout lacks routes a PR adds, so
  // `router.push("/spend")` failed to typecheck on a correct tree (2026-12-01 build). Without the
  // file, routes are plain strings, the same as a clean CI checkout; the e2e Metro writes it again.
  rmSync(path.join(root, "packages/app/.expo/types/router.d.ts"), { force: true });
  staticResults.push({
    name: "typecheck",
    ...(await run("typecheck", "npm", ["run", "typecheck"])),
  });
  staticResults.push({ name: "lint", ...(await run("lint", "npm", ["run", "lint"])) });
  // Only a GitHub job has the Android SDK for sure.
  if (job !== null) await compileAndroid();
}

const gitLines = (...gitArgs) => {
  const result = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8", maxBuffer: 2 ** 26 });
  return result.status === 0 ? result.stdout.split("\n").filter(Boolean) : null;
};

// Nothing else here reads Kotlin or Java, so an error in it stayed unseen until the app was built.
async function compileAndroid() {
  // Without renames, a file that moved away is listed under its old name too.
  const changed = gitLines("diff", "--name-only", "--no-renames", "origin/main...HEAD");
  if (changed === null) {
    staticResults.push({ name: "Android compile (no origin/main to compare with)", ok: false });
    return;
  }
  if (!touchesAndroidCode(changed)) return;
  const env = {
    // React Native's Gradle plugin asks for this one; a GitHub machine has several.
    JAVA_HOME: process.env.JAVA_HOME_21_X64 ?? process.env.JAVA_HOME,
    CI: "1",
    NODE_ENV: "production",
  };
  // An install fetches the code grammars Gradle asks for, and the job's saved node_modules skips
  // installs. With that variable it leaves out the iOS math library.
  const grammars = ["packages/react-native-enriched-markdown/postinstall.mjs"];
  await run("android-grammars", "node", grammars, { env: { PASEO_FDROID_BUILD: "1" } });
  const prebuild = ["expo", "prebuild", "--platform", "android", "--no-install", "--clean"];
  const app = "packages/app";
  let step = await run("android-prebuild", "npx", prebuild, { cwd: app, env });
  let reasons = ["expo prebuild failed"];
  if (step.ok) {
    const gradleFiles = gitLines("ls-files", "packages/*/android/build.gradle");
    const tasks = androidCompileTasks(
      gradleFiles,
      (folder) => readJson(path.join(root, folder, "package.json")).name,
    );
    const gradleArgs = ["--no-daemon", "--continue", ...tasks];
    step = await run("android-compile", "./gradlew", gradleArgs, { cwd: `${app}/android`, env });
    reasons = androidCompileErrors(readFileSync(step.logPath, "utf8"));
  }
  const shown = step.ok ? "" : ` (${reasons.slice(0, 5).join("; ")})`;
  staticResults.push({ name: `Android compile${shown}`, ...step });
}

// One job has its machine to itself; a check beside other work keeps to two.
const vitestWorkers = job === null ? 2 : os.availableParallelism();

// The unit tests, one package at a time. A job runs the server's beside the rest: that suite takes
// its files one by one and leaves most of the machine idle. Each half is split over the jobs alone,
// so every job gets its share of both.
async function unitStep() {
  const files = unitFiles();
  if (job === null) return runTests("", files);
  const isServer = (file) => file.startsWith("packages/server/");
  await Promise.all([
    runTests("server-", jobFiles(files.filter(isServer))),
    runTests("rest-", jobFiles(files.filter((file) => !isServer(file)))),
  ]);
}

// As the CLI's run-all.ts runs one: a home of its own, and none of the settings of the daemon this
// check may run under.
async function runCliScript(file) {
  const home = mkdtempSync(path.join(os.tmpdir(), "cli-test-home-"));
  const paseoVars = Object.keys(baseEnv).filter((key) => key.startsWith("PASEO_"));
  const env = {
    ...Object.fromEntries(paseoVars.map((key) => [key, undefined])),
    HOME: home,
    PATH: [path.join(root, "node_modules/.bin"), baseEnv.PATH].join(path.delimiter),
    PASEO_LOCAL_SPEECH_AUTO_DOWNLOAD: "0",
    PASEO_DICTATION_ENABLED: "0",
    PASEO_VOICE_MODE_ENABLED: "0",
  };
  const attempt = (suffix) =>
    run(`cli-${path.basename(file, ".test.ts")}${suffix}`, "npx", ["tsx", path.join(root, file)], {
      cwd: "packages/cli",
      env,
    });
  try {
    await withRetry(file, attempt);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Runs a test file that is a command, and once more when it fails, like the Vitest ones. */
async function withRetry(file, attempt) {
  let last = await attempt("");
  if (!last.ok) {
    last = await attempt("-retry");
    if (last.ok) flaky.push(file);
  }
  results.set(file, last.ok);
  fileSeconds.set(file, last.seconds);
}

async function runTests(prefix, testFiles) {
  for (const [index, testRun] of planTestRuns(testFiles, isNodeTest).entries()) {
    if (testRun.kind === "node-test") {
      for (const file of testRun.files) {
        const nodeTest = await run(`node-test-${path.basename(file)}`, "node", ["--test", file]);
        results.set(file, nodeTest.ok);
        fileSeconds.set(file, nodeTest.seconds);
      }
      continue;
    }
    if (testRun.kind === "cli-script") {
      for (const file of testRun.files) await runCliScript(file);
      continue;
    }
    if (testRun.project === "browser") await installBrowser();
    // As its `npm test` does. Else two test files that load Electron unpack it over each other.
    if (testRun.cwd === "packages/desktop")
      await run("install-electron", "npx", ["install-electron"]);
    const name = `vitest-${prefix}${index}-${path.basename(path.resolve(root, testRun.cwd))}${testRun.project ? `-${testRun.project}` : ""}`;
    const vitest = async (attempt, files) => {
      const jsonPath = path.join(logDir, `${attempt}.json`);
      const { seconds } = await run(
        attempt,
        "npx",
        [
          "vitest",
          "run",
          ...(testRun.project ? ["--project", testRun.project] : []),
          `--maxWorkers=${vitestWorkers}`,
          // fork-check looks for behavior regressions, not speed. Some upstream tests sit near
          // Vitest's 5s default on macOS and fail whenever the machine is busy.
          "--testTimeout=30000",
          "--reporter=json",
          `--outputFile=${jsonPath}`,
          ...files.map((file) => path.relative(testRun.cwd, file)),
        ],
        // Infinity: Chromium runs out of address space over many files without a collection between
        // them (packages/app/scripts/run-tests.mjs has the whole story).
        { cwd: testRun.cwd, env: { VITEST_CHROMIUM_GC_DISK_THRESHOLD_GB: "Infinity" } },
      );
      const report = readJson(jsonPath);
      for (const [file, spent] of vitestFileSeconds(report, root, seconds)) {
        if (!fileSeconds.has(file)) fileSeconds.set(file, spent);
      }
      return { results: vitestFileResults(report, root, files), report };
    };
    const { results: first, report: firstReport } = await vitest(name, testRun.files);
    const failedFirst = testRun.files.filter((file) => !first.get(file));
    const retry =
      failedFirst.length > 0 ? (await vitest(`${name}-retry`, failedFirst)).results : new Map();
    for (const file of testRun.files) {
      const ok = first.get(file) || retry.get(file) === true;
      if (!first.get(file) && ok) {
        flaky.push(`${file} ${vitestFailure(firstReport, root, file)}`);
      }
      results.set(file, ok);
    }
  }
}

// The Electron app itself, as upstream's CI runs it.
async function desktopStep() {
  const cwd = "packages/desktop";
  await run("install-electron", "npx", ["install-electron"], { cwd });
  const command = (name, program, commandArgs) =>
    withRetry(`${cwd}/e2e/${name}.e2e.mjs`, (suffix) =>
      run(`desktop-${name}${suffix}`, program, commandArgs, {
        cwd,
        env: {
          PASEO_DESKTOP_LIFECYCLE_ARTIFACT_DIR: path.join(logDir, "desktop-lifecycle"),
          PASEO_DESKTOP_BROWSER_E2E_ARTIFACT_DIR: path.join(logDir, "desktop-browser"),
        },
      }),
    );
  const screen = ["-a", "--server-args=-screen 0 1280x800x24"];
  await command("daemon-lifecycle", "xvfb-run", [...screen, "npm", "run", "test:e2e:lifecycle"]);
  const specs = gitLines("ls-files", `${cwd}/e2e/*.spec.ts`);
  const jsonPath = path.join(logDir, "desktop-renderer.json");
  await run(
    "desktop-renderer",
    "npm",
    ["run", "test:e2e:renderer", "--", "--retries=1", "--reporter=list,json"],
    { cwd, env: { PLAYWRIGHT_JSON_OUTPUT_NAME: jsonPath } },
  );
  const report = readJson(jsonPath);
  const testDir = `${cwd}/e2e`;
  for (const [file, passed] of playwrightFileResults(report, testDir, specs)) {
    results.set(file, passed);
  }
  flaky.push(...playwrightRetried(report, testDir));
  await command("browser-tabs", "npm", ["run", "test:e2e:browser-tabs"]);
}

// The unit tests may still be running when the e2e step starts (see below), so leave them
// room. Measured on the Omen: with 3 workers the run itself took about 10 GB, and
// MemAvailable should stay above 5 GB so earlyoom has nothing to kill. Other agents' builds
// and emulators take memory too, which is why the reserve is generous.
const PARALLEL_RESERVE_GB = 5;

// `--e2e-workers` or E2E_WORKERS wins; otherwise free memory decides. Without /proc/meminfo
// (macOS) that is one worker, as before.
function chooseE2eWorkers(reserveGb) {
  const forced = args["e2e-workers"] ?? process.env.E2E_WORKERS;
  if (forced !== undefined) {
    const workers = Number(forced);
    if (!Number.isInteger(workers) || workers < 1) {
      throw new Error(`e2e workers must be a positive integer, got "${forced}"`);
    }
    return { workers, why: "override" };
  }
  let availableGb = null;
  try {
    availableGb = memAvailableGb(readFileSync("/proc/meminfo", "utf8"));
  } catch {}
  if (availableGb === null) return { workers: 1, why: "free memory unknown" };
  const workers = pickE2eWorkers(availableGb, reserveGb);
  const reserved = reserveGb > 0 ? `, ${reserveGb} GB kept for the unit steps` : "";
  return { workers, why: `${availableGb.toFixed(1)} GB available${reserved}` };
}

async function e2eStep({ reserveGb }) {
  const files = specFiles();
  const specs = job === null ? files : jobFiles(files);
  if (specs.length === 0) return;
  if (!(await installBrowser()).ok) {
    progress("e2e: not run (playwright install chromium failed); every spec counts as failed");
    for (const spec of specs) results.set(spec, false);
    return;
  }
  const { workers, why } = chooseE2eWorkers(reserveGb);
  progress(`e2e: ${workers} Playwright worker${workers === 1 ? "" : "s"} (${why})`);
  const jsonPath = path.join(logDir, "e2e.json");
  const e2e = await run(
    "e2e",
    "npx",
    [
      "playwright",
      "test",
      "--project=browser",
      "--retries=1",
      // Nobody watches the weekly run, so the first failure of a shaky test has to explain itself.
      ...(args.all ? ["--trace=retain-on-failure"] : []),
      // A few spec files hold minutes of tests; kept on one worker, the longest would set the time
      // of the whole check while the job's other workers sit idle.
      ...(job === null ? [] : ["--fully-parallel"]),
      // list streams each spec to the log as it finishes; json is what the verdicts read.
      "--reporter=list,json",
      ...specs.map((spec) => path.relative("packages/app", spec)),
    ],
    {
      cwd: "packages/app",
      env: { PLAYWRIGHT_JSON_OUTPUT_NAME: jsonPath, E2E_WORKERS: String(workers) },
    },
  );
  const report = readJson(jsonPath);
  const testDir = "packages/app/e2e/browser";
  for (const [file, passed] of playwrightFileResults(report, testDir, specs)) {
    results.set(file, passed);
  }
  for (const [file, spent] of playwrightFileSeconds(report, testDir)) fileSeconds.set(file, spent);
  flaky.push(...playwrightRetried(report, testDir));
  // A non-zero exit with no failing spec to show for it (a broken teardown) still fails a job.
  if (job !== null && !e2e.ok) jobProblems.push(`${job.name}: Playwright exited non-zero.`);
}

// The e2e step is the long one and starts its own Metro and daemon, so it runs beside the unit
// tests. It waits for typecheck and lint: Metro's first bundle compile is CPU-bound, and under
// a busy machine it ran past its 2 minute warmup while typecheck was still going. --bail keeps
// the old order: e2e only after everything else passes.
let e2eSkipped = false;
const jobProblems = [];
if (job !== null) {
  if (job.kind === "static") await staticStep();
  else if (job.kind === "unit") await unitStep();
  else if (job.kind === "e2e") await e2eStep({ reserveGb: 0 });
  else if (job.kind === "desktop") await desktopStep();
} else {
  await staticStep();
  if (args.e2e && !args.bail) {
    await Promise.all([unitStep(), e2eStep({ reserveGb: PARALLEL_RESERVE_GB })]);
  } else {
    await unitStep();
    if (args.e2e) {
      const failedBeforeE2e =
        listErrors.length > 0 ||
        staticResults.some((r) => !r.ok) ||
        [...results.values()].some((ok) => !ok);
      if (failedBeforeE2e) {
        e2eSkipped = true;
        progress("e2e: skipped (--bail; static or unit checks already failed)");
      } else {
        await e2eStep({ reserveGb: 0 });
      }
    }
  }
}

const verdicts = featureVerdicts(features, results);
const failing = verdicts.filter((v) => v.status === "fail");
const notRun = verdicts.filter((v) => v.status === "not-run");
const staticFailures = staticResults.filter((r) => !r.ok);
// A feature names the files it lists. With `--all` a red file that nobody lists counts too.
const redFiles = args.all ? [...results].filter(([, passed]) => !passed).map(([file]) => file) : [];
const ok =
  listErrors.length === 0 &&
  staticFailures.length === 0 &&
  failing.length === 0 &&
  jobProblems.length === 0 &&
  redFiles.length === 0;
const passing = verdicts.filter((v) => v.status === "pass").length;
const head = spawnSync("git", ["log", "-1", "--format=%h %s"], { cwd: root, encoding: "utf8" });
let scope = args.all ? " (every unit test; e2e not run)" : " (unit only; e2e not run)";
if (e2eSkipped) scope = " (unit only; e2e skipped after a failure)";
else if (args.e2e) scope = " (unit + e2e)";

const lines = [
  `## Fork check: ${ok ? "PASS" : "FAIL"}`,
  "",
  job !== null
    ? `Commit ${head.stdout.trim()}. Job ${job.name}: ${results.size} test files ran.`
    : `Commit ${head.stdout.trim()}. ${passing} of ${verdicts.length} features pass${scope}.`,
  "",
];
if (staticResults.length > 0) {
  lines.push(
    `- ${staticResults.map((r) => `${r.name} ${r.ok ? "passed" : `FAILED (${r.logPath})`}`).join(", ")}`,
  );
}
for (const error of listErrors) lines.push(`- Feature list: ${error}`);
for (const problem of jobProblems) lines.push(`- ${problem}`);
for (const verdict of failing) {
  lines.push(`- FAIL #${verdict.pr} ${verdict.title}: ${verdict.failed.join(", ")}`);
}
for (const file of redFiles) lines.push(`- FAIL ${file}`);
if (notRun.length > 0 && job === null) {
  lines.push(`- Not run: ${notRun.map((v) => `#${v.pr}`).join(" ")}`);
}
const untested = verdicts.filter((v) => v.status === "untested").map((v) => `#${v.pr}`);
if (untested.length > 0 && job === null) lines.push(`- No tests by design: ${untested.join(" ")}`);
if (flaky.length > 0) lines.push(`- Flaky (failed, then passed on rerun): ${flaky.join("; ")}`);
lines.push("", `Logs: ${logDir}`);

const report = `${lines.join("\n")}\n`;
process.stdout.write(report);
if (args.report) writeFileSync(args.report, report);
// What fork-build merges from every GitHub job to name the failing fork PRs (fork-check.yml).
if (args.results) {
  const files = Object.fromEntries(results);
  const seconds = Object.fromEntries(
    [...fileSeconds].map(([file, spent]) => [file, Math.round(spent * 10) / 10]),
  );
  const staticOutcome = staticResults.map(({ name, ok: passed }) => ({ name, ok: passed }));
  writeFileSync(
    args.results,
    `${JSON.stringify({ ok, job: job?.name ?? null, static: staticOutcome, listErrors, files, flaky, seconds })}\n`,
  );
}
process.exit(ok ? 0 : 1);
