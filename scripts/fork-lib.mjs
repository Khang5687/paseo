// Fork-only (Khang5687/paseo); never upstreamed.
// Pure logic shared by scripts/fork-check.mjs and scripts/fork-sync.mjs: reading the fork
// feature list, mapping test results and upstream changes back to fork PRs.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

// One file per fork PR, so two PRs merged in one build never touch the same file.
export const FEATURES_DIR = "scripts/fork-features";

/**
 * Every `<N>.json` in the features folder, ordered by PR number. A file whose `pr` is not N throws.
 * A `tests` or `e2e` of the wrong shape is read as `[]` and named in the feature's `problems`, so
 * the run goes on and `validateFeatures` reports it (#385 lacked `tests` and crashed a build).
 */
export function loadFeatures(root) {
  const dir = path.join(root, FEATURES_DIR);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const feature = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
      if (`${feature.pr}.json` !== name) {
        throw new Error(
          `${FEATURES_DIR}/${name} has "pr": ${feature.pr}; the file must be named <pr>.json.`,
        );
      }
      const problems = [];
      for (const field of ["tests", "e2e"]) {
        const value = feature[field];
        if (field === "e2e" && value === undefined) continue;
        if (Array.isArray(value) && value.every((file) => typeof file === "string")) continue;
        problems.push(`${FEATURES_DIR}/${name}: "${field}" must be a list of test files.`);
        feature[field] = [];
      }
      if (problems.length > 0) feature.problems = problems;
      return feature;
    })
    .sort((a, b) => a.pr - b.pr);
}

function activeFeatures(features) {
  return features.filter((feature) => feature.retired === undefined);
}

/**
 * Problems that make fork-check fail: a guarding test that no longer exists (usually upstream
 * moved or deleted it), a feature with nothing guarding it, or a merged fork PR with no entry.
 */
export function validateFeatures(features, { exists, mergedPrs }) {
  const errors = [];
  const listed = new Set(features.map((feature) => feature.pr));
  for (const pr of mergedPrs) {
    if (!listed.has(pr)) {
      errors.push(`#${pr} is merged on main but has no ${FEATURES_DIR}/${pr}.json.`);
    }
  }
  for (const feature of activeFeatures(features)) {
    errors.push(...(feature.problems ?? []));
    const guards = [...feature.tests, ...(feature.e2e ?? [])];
    if (guards.length === 0 && feature.untested === undefined && !feature.problems) {
      errors.push(`#${feature.pr} lists no tests and no "untested" reason.`);
    }
    for (const file of guards) {
      if (!exists(file)) {
        errors.push(`#${feature.pr}: test ${file} no longer exists (moved or deleted upstream?).`);
      }
    }
  }
  return errors;
}

// Their own runners start these: Playwright, the GPUI app with its own install (ghostty-vt.yml), and
// the repo a store screenshot shows.
const OTHER_RUNNER = /^(packages\/[^/]+\/e2e|packages\/app\/gpui|assets)\//;
// They need a provider's login or a local model, or a machine whose speed is known.
const NEEDS_MORE = /\.((real|live|local)\.(e2e\.)?|perf\.e2e\.)test\.\w+$/;
// The CLI's own tests are scripts, each with a daemon of its own. Its run-all.ts takes these, and
// leaves out the folders beside them.
const CLI_SCRIPT = /^packages\/cli\/tests\/(\d{2}-[^/]*\.test\.ts$)?/;
// Asks OpenCode for its models, and on a GitHub machine it gives no answer within the minute.
const NOT_ON_GITHUB = "packages/cli/tests/15-provider.test.ts";

/**
 * Every test among the repo's `files` that needs only the code: unit and browser tests, the ones
 * that start a daemon, and the CLI's. Of those that need more, only the `named` ones.
 */
export function everyTestFile(files, named) {
  const always = new Set(named);
  return files.filter((file) => {
    if (always.has(file)) return true;
    const cliTest = CLI_SCRIPT.exec(file);
    if (cliTest) return cliTest[1] !== undefined && file !== NOT_ON_GITHUB;
    return /\.test\.(ts|tsx|mjs)$/.test(file) && !OTHER_RUNNER.test(file) && !NEEDS_MORE.test(file);
  });
}

const APP_SPEC = /^packages\/app\/e2e\/browser\/.*\.spec\.ts$/;
// They measure speed, and skip themselves unless an environment variable asks for them.
const SPEED_SPEC =
  /\/(agent-update-cost|(diff|replica-cache|terminal)-performance|terminal-keystroke-stress)\.spec\.ts$/;

/**
 * The app's browser specs among the repo's `files` that no fork PR lists. Every check runs the
 * listed ones. `*.real.spec.ts` need a provider's or GitHub's login.
 */
export function unlistedSpecs(files, listed) {
  const known = new Set(listed);
  return files.filter(
    (file) =>
      APP_SPEC.test(file) &&
      !file.endsWith(".real.spec.ts") &&
      !SPEED_SPEC.test(file) &&
      !known.has(file),
  );
}

const OUR_ANDROID_CODE =
  /^packages\/(app\/modules\/)?[^/]+\/android\/(?!src\/(test|androidTest)\/)/;

/** Whether one of the `changed` files is Android code of ours. Its tests are not compiled here. */
export const touchesAndroidCode = (changed) => changed.some((file) => OUR_ANDROID_CODE.test(file));

/**
 * The Gradle tasks that compile that code and pack nothing. The Java task of a project waits for its
 * Kotlin one. Autolinking names a project after its package.
 */
export function androidCompileTasks(gradleFiles, packageNameOf) {
  return gradleFiles.map((file) => {
    const name = packageNameOf(path.posix.dirname(path.posix.dirname(file)));
    return `:${name.replace("@", "").replace("/", "-")}:compileReleaseJavaWithJavac`;
  });
}

/**
 * What the Kotlin and Java compilers called an error, each as "File.kt:12:5 message". Without one,
 * what Gradle says went wrong.
 */
export function androidCompileErrors(log) {
  const errors = [
    ...log.matchAll(/^(?:e: file:\/\/)?\/\S*\/([^/\s]+\.(?:kt|java):\d+\S*) (?:error: )?(.*)$/gm),
  ]
    .filter(([line]) => line.startsWith("e: ") || line.includes(": error: "))
    .map(([, place, message]) => `${place.replace(/:$/, "")} ${message}`);
  if (errors.length > 0) return errors;
  return [...log.matchAll(/^\* What went wrong:\n(.+)(?:\n> (.+))?/gm)].map(
    ([, step, reason]) => reason ?? step,
  );
}

/**
 * Groups test files into the runs fork-check makes: one Vitest run per workspace package
 * (`packages/<name>`, and `plugins`, which is one package), app browser tests through the
 * browser project, and the files `isNodeTest` names through node --test. Scripts written for Vitest,
 * the website and the plugin examples have no Vitest config of their own; upstream's CI runs them
 * with the one of the repo.
 */
export function planTestRuns(files, isNodeTest = (file) => file.startsWith("scripts/")) {
  const runs = new Map();
  const add = (key, init, file) => {
    if (!runs.has(key)) runs.set(key, { ...init, files: [] });
    runs.get(key).files.push(file);
  };
  for (const file of [...new Set(files)].sort()) {
    const cwd = /^(packages\/[^/]+|plugins)\//.exec(file)?.[1];
    if (isNodeTest(file)) {
      add("node-test", { kind: "node-test", cwd: "." }, file);
    } else if (CLI_SCRIPT.test(file)) {
      add("cli-script", { kind: "cli-script", cwd: "packages/cli" }, file);
    } else if (cwd === undefined || cwd === "packages/website") {
      add("root", { kind: "vitest", cwd: "." }, file);
    } else if (cwd === "packages/app" && /\.browser\.(test|spec)\.tsx?$/.test(file)) {
      add("app-browser", { kind: "vitest", cwd, project: "browser" }, file);
    } else {
      add(cwd, { kind: "vitest", cwd, project: cwd === "packages/app" ? "unit" : undefined }, file);
    }
  }
  return [...runs.values()];
}

/**
 * Playwright workers for the e2e step from free memory. Each extra worker costs about 1 GB (a
 * Chromium renderer plus its test daemons); Metro, about 1.7 GB, is shared. `reserveGb` is what
 * the typecheck and unit steps may still claim while the e2e step runs beside them.
 */
export function pickE2eWorkers(availableGb, reserveGb = 0) {
  const free = availableGb - reserveGb;
  if (free >= 9) return 3;
  if (free >= 6) return 2;
  return 1;
}

/** `MemAvailable` from /proc/meminfo text, in GB; null when the file has no such line. */
export function memAvailableGb(meminfo) {
  const kb = /^MemAvailable:\s+(\d+) kB/m.exec(meminfo)?.[1];
  return kb === undefined ? null : Number(kb) / 1024 / 1024;
}

/**
 * Per-file status from a Vitest JSON report; files absent from the report count as failed. So does
 * a file with no test in it: when the browser cannot start, Vitest lists every browser file as
 * "passed" with nothing run, which hid 37 files on GitHub until 2026-12-23.
 */
export function vitestFileResults(report, root, files) {
  const byFile = new Map();
  for (const result of report?.testResults ?? []) {
    const ran = (result.assertionResults ?? []).length > 0;
    byFile.set(path.relative(root, result.name), ran && result.status === "passed");
  }
  return new Map(files.map((file) => [file, byFile.get(file) ?? false]));
}

/** What a file that failed in a Vitest run says first: its test's name and the first line of the error. */
export function vitestFailure(report, root, file) {
  const result = report?.testResults?.find(({ name }) => path.relative(root, name) === file);
  const failed = result?.assertionResults?.find(({ status }) => status === "failed");
  const message = failed?.failureMessages?.[0] ?? (result?.message || "no result");
  // The JSON report has this in place of "Test timed out in 30000ms".
  const error = message.startsWith("Error: STACK_TRACE_ERROR")
    ? "ran into its time limit"
    : stripVTControlCharacters(message).split("\n")[0];
  return failed
    ? `"${failed.title}" (${Math.round(failed.duration / 1000)} s, ${error})`
    : `(${error})`;
}

// What a file costs beside its own tests: loading it and its imports.
const FILE_OVERHEAD_SECONDS = 0.5;

/**
 * Splits the `wallSeconds` of one Vitest run over its files by their own test time, so the shares
 * add up to what the run took whatever its worker count.
 */
export function vitestFileSeconds(report, root, wallSeconds) {
  const own = (report?.testResults ?? []).map((result) => [
    path.relative(root, result.name),
    Math.max(0, result.endTime - result.startTime) / 1000 + FILE_OVERHEAD_SECONDS,
  ]);
  const total = own.reduce((sum, [, seconds]) => sum + seconds, 0);
  return new Map(own.map(([file, seconds]) => [file, (seconds / total) * wallSeconds]));
}

/** Every test of a Playwright JSON report as `[spec file, title, its tries]`, nested ones included. */
function playwrightTests(report, testDir) {
  const visit = (suite, file) => [
    ...(suite.specs ?? []).flatMap((spec) =>
      (spec.tests ?? []).map((test) => [path.join(testDir, file), spec.title, test.results ?? []]),
    ),
    ...(suite.suites ?? []).flatMap((child) => visit(child, child.file ?? file)),
  ];
  return (report?.suites ?? []).flatMap((suite) => visit(suite, suite.file));
}

/** Seconds each spec file of a Playwright JSON report took: the last try of every test in it. */
export function playwrightFileSeconds(report, testDir) {
  const seconds = new Map();
  for (const [file, , tries] of playwrightTests(report, testDir)) {
    seconds.set(file, (seconds.get(file) ?? 0) + (tries.at(-1)?.duration ?? 0) / 1000);
  }
  return seconds;
}

/**
 * The tests that passed only on a later try, each with what the first try cost and said. A first
 * try that hangs until its timeout adds minutes to a check that is green in the end.
 */
export function playwrightRetried(report, testDir) {
  return playwrightTests(report, testDir)
    .filter(([, , tries]) => tries.length > 1 && tries.at(-1).status === "passed")
    .map(([file, title, [first]]) => {
      const error = stripVTControlCharacters(first.errors?.[0]?.message ?? first.status);
      const cost = Math.round(first.duration / 1000);
      return `${file} "${title}" (${cost} s, ${error.split("\n")[0]})`;
    });
}

/**
 * Splits `files` into `count` shards that should take equally long: the longest file first, each
 * into the shard with the least to do so far. `seconds` maps a file to what it took before; a file
 * it does not know counts as `fallback`. Every machine of one check computes this for itself, so
 * the same input must always give the same split, and every file is in exactly one shard.
 */
export function planShards(files, seconds, count, fallback) {
  const cost = (file) => seconds[file] ?? fallback;
  const ordered = [...new Set(files)].sort(
    (a, b) => cost(b) - cost(a) || (a < b ? -1 : Number(a > b)),
  );
  const shards = Array.from({ length: count }, () => ({ total: 0, files: [] }));
  for (const file of ordered) {
    const least = shards.reduce((best, shard) => (shard.total < best.total ? shard : best));
    least.files.push(file);
    least.total += cost(file);
  }
  return shards.map((shard) => shard.files.sort());
}

/**
 * Per-file status from a Playwright JSON report; a file passes only if every test in it passed.
 * A file the report does not mention counts as failed.
 */
export function playwrightFileResults(report, testDir, files) {
  const okByFile = new Map();
  const visit = (suite, file) => {
    const suiteFile = suite.file ?? file;
    for (const spec of suite.specs ?? []) {
      okByFile.set(suiteFile, (okByFile.get(suiteFile) ?? true) && spec.ok);
    }
    for (const child of suite.suites ?? []) visit(child, suiteFile);
  };
  for (const suite of report?.suites ?? []) visit(suite, suite.file);
  return new Map(files.map((file) => [file, okByFile.get(path.relative(testDir, file)) ?? false]));
}

/** Feature verdicts from per-file results. A feature with no file in `results` was not run. */
export function featureVerdicts(features, results) {
  return activeFeatures(features).map((feature) => {
    const guards = [...feature.tests, ...(feature.e2e ?? [])];
    const ran = guards.filter((file) => results.has(file));
    const failed = ran.filter((file) => !results.get(file));
    let status = "pass";
    if (ran.length === 0) status = feature.untested === undefined ? "not-run" : "untested";
    else if (failed.length > 0) status = "fail";
    return { pr: feature.pr, title: feature.title, status, failed };
  });
}

/**
 * Per-line owners of a file from `git blame --porcelain`: the fork PR whose commits wrote the
 * line, "sync" for a line written while resolving an earlier upstream merge, null for upstream.
 * `ownerOf(sha)` returns that owner for a commit.
 */
export function parseBlameOwners(porcelain, ownerOf) {
  const lines = [];
  const owners = [];
  let sha = null;
  for (const line of porcelain.split("\n")) {
    const header = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (header) sha = header[1];
    else if (line.startsWith("\t")) {
      lines.push(line.slice(1));
      owners.push(ownerOf(sha));
    }
  }
  return { lines, owners };
}

/** Old-side lines (context and removed) of each hunk in a unified diff of one file. */
export function parseHunks(diff) {
  const hunks = [];
  let current = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) {
      current = [];
      hunks.push(current);
    } else if (current && (line.startsWith(" ") || line.startsWith("-"))) {
      current.push(line.slice(1));
    }
  }
  return hunks;
}

/** Ours-side lines of each conflict block in a file with conflict markers. */
export function conflictBlocks(text) {
  const blocks = [];
  let current = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("<<<<<<<")) current = [];
    else if (current && (line.startsWith("|||||||") || line.startsWith("======="))) {
      blocks.push(current);
      current = null;
    } else if (current) current.push(line);
  }
  return blocks;
}

function locateBlock(lines, block) {
  if (block.length === 0) return -1;
  outer: for (let start = 0; start + block.length <= lines.length; start += 1) {
    for (let offset = 0; offset < block.length; offset += 1) {
      if (lines[start + offset] !== block[offset]) continue outer;
    }
    return start;
  }
  return -1;
}

const lineCounts = new WeakMap();

function uniqueLineIndexes(blame, block) {
  if (!lineCounts.has(blame)) {
    const counts = new Map();
    blame.lines.forEach((line, index) => {
      const seen = counts.get(line);
      counts.set(line, seen === undefined ? index : -1);
    });
    lineCounts.set(blame, counts);
  }
  const counts = lineCounts.get(blame);
  return block.map((line) => counts.get(line) ?? -1).filter((index) => index >= 0);
}

/**
 * Fork owners of the lines in `blame` that each block sits on, plus `margin` lines either side
 * (code next to a fork change usually matters to it). When the fork has edited inside the
 * block, it is found through the block's lines that occur once in the file, spanning the fork
 * lines between them. A block with no such line yields every fork owner in the file.
 */
export function forkOwnersAt(blame, blocks, margin) {
  const found = new Set();
  const addRange = (from, to) => {
    for (const owner of blame.owners.slice(Math.max(0, from), to)) {
      if (owner !== null) found.add(owner);
    }
  };
  for (const block of blocks) {
    const start = locateBlock(blame.lines, block);
    if (start !== -1) {
      addRange(start - margin, start + block.length + margin);
      continue;
    }
    const anchors = uniqueLineIndexes(blame, block);
    if (anchors.length === 0) {
      addRange(0, blame.owners.length);
      continue;
    }
    const first = Math.min(...anchors);
    const last = Math.max(...anchors);
    if (last - first <= block.length + 40) addRange(first - margin, last + margin + 1);
    else for (const anchor of anchors) addRange(anchor - margin, anchor + margin + 1);
  }
  return found;
}

/**
 * Groups `touches` ([{ sha, subject, file, owners }]) by fork owner, most-touched first. This
 * is where upstream replaces or breaks fork work, so it is what a human reads first.
 */
export function riskReport(touches) {
  const byOwner = new Map();
  for (const touch of touches) {
    for (const owner of touch.owners) {
      if (!byOwner.has(owner)) byOwner.set(owner, new Map());
      const commits = byOwner.get(owner);
      if (!commits.has(touch.sha)) {
        commits.set(touch.sha, { sha: touch.sha, subject: touch.subject, files: [] });
      }
      commits.get(touch.sha).files.push(touch.file);
    }
  }
  return [...byOwner.entries()]
    .map(([owner, commits]) => ({ owner, commits: [...commits.values()] }))
    .sort(
      (a, b) =>
        b.commits.length - a.commits.length || String(a.owner).localeCompare(String(b.owner)),
    );
}

/** Parses `git log --name-status --format=%x00%h%x09%s` output. */
export function parseNameStatusLog(text) {
  return text
    .split("\0")
    .filter((chunk) => chunk.trim().length > 0)
    .map((chunk) => {
      const [header, ...lines] = chunk.split("\n");
      const [sha, ...subject] = header.split("\t");
      const changes = lines
        .filter((line) => line.length > 0)
        .flatMap((line) => {
          const [status, ...paths] = line.split("\t");
          // Renames list old and new path; both belong to whoever owned the old one.
          return paths.map((file) => ({ status: status[0], file }));
        });
      return { sha, subject: subject.join("\t"), changes };
    });
}

/** Fork PR numbers from `git log --first-parent --merges --format=%s` output. */
export function mergedForkPrs(subjects) {
  return subjects
    .split("\n")
    .map((subject) => /^Merge #(\d+): /.exec(subject))
    .filter(Boolean)
    .map((match) => Number(match[1]));
}
