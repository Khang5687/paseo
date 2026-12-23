#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// GitHub builds the apps, this machine signs them. .github/workflows/fork-apps.yml runs one job per
// app; the parts that need a signing key, the kept APK or this machine's daemon folder happen here,
// in seconds and with little memory. See "Built on GitHub" in docs/fork-updates.md.
//
//   node scripts/fork-apps.mjs make <app> --build <id> --out <dir> [--base <run id>]
//       a workflow job: builds the app of this checkout, unsigned, into <dir>/whole, and into
//       <dir>/delta how it differs from the one that run made
//   node scripts/fork-apps.mjs take <app> --run <run id> --build <id> --out <dir>
//       on the build host, in a checkout of the same commit: waits for that job, downloads what it
//       made, checks it, and finishes the app into <dir>
//   node scripts/fork-apps.mjs plan
//       says which jobs this checkout's commit needs, and why
//
// Apps: mac, daemon, modules (the daemon's node_modules, for a new lockfile), android and ios (only
// the JavaScript), apk (the whole Android app). `take daemon --modules` waits for both.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createTimer, dispatchFailureReason, gitRoot, hashInputs } from "./fork-build-lib.mjs";
import { ANDROID_RELEASE_TAG, androidAssetName } from "./fork-android-publish.mjs";
import { gh, ghJson, keep, keptRuns, receive, runner, ship } from "./fork-artifacts.mjs";
import { IOS_RELEASE_TAG, iosAssetName } from "./fork-ios-publish.mjs";
import { bundleApp } from "./fork-js-bundle.mjs";
import { applyModulesDelta, modulesRun, packModules, writeModulesDelta } from "./fork-modules.mjs";
import { MAC_RELEASE_TAG, macAssetName } from "./fork-mac-publish.mjs";
import { metroTmpDir } from "./fork-metro-cache.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { isMainModule } from "./is-main-module.mjs";

export const APPS_WORKFLOW = "fork-apps.yml";

/** fork-ios-ipa.mjs's exit codes that are answers, not failures. */
export const IPHONE_NOTES = { 5: "no phone file changed", 6: "needs a full build on GitHub" };

// The two files a whole APK needs, as repo secrets. With both set GitHub makes it; without them this
// machine does. That is the only switch.
const APK_SECRETS = {
  FORK_GOOGLE_SERVICES: "google-services.debug.json",
  FORK_EAS_JSON: "eas.json",
};
const UNSIGNED_MAC = "mac-unsigned.tar";
const DAEMON_BUILT = "daemon-built.tar";
const MODULES = "modules.tar";
const MODULES_CHANGED = "changed.tar";
const PHONE_JS = "js.tar";
const APK_SHELL = "shell.tar";
// One file that changes a little each time, so the next one travels as its difference to this one.
const DELTA_APPS = ["mac", "daemon", "android", "ios"];

const appsBranch = (id) => `fork-apps/${id}`;
const git = (cwd, ...gitArgs) => execFileSync("git", gitArgs, { cwd, encoding: "utf8" }).trim();

/** The apps this build host makes out of one commit's files, by their place in `dir`. */
export function appFiles(dir) {
  return {
    mac: path.join(dir, "Paseo-mac-arm64.tgz"),
    macMeta: path.join(dir, "Paseo-mac-arm64.json"),
    apk: path.join(dir, "android.apk"),
    iphoneDir: path.join(dir, "iphone"),
    ipa: path.join(dir, "iphone", "Paseo.ipa"),
  };
}

/** A script's own answer about the commit in `root`: its exit code and the last line it wrote. */
function ask(root, script) {
  const done = spawnSync("node", [`scripts/${script}`, "--plan"], { cwd: root, encoding: "utf8" });
  const line = (done.stderr ?? "").trim().split("\n").pop();
  return { code: done.status, reason: line.replace(/^\[[^\]]+\] /, "") };
}

/** The finished daemon folders on this machine. */
function daemonReleases() {
  const releases = path.join(os.homedir(), "paseo-fork/releases");
  return (existsSync(releases) ? readdirSync(releases) : [])
    .map((name) => path.join(releases, name))
    .filter((release) => existsSync(path.join(release, ".fork-built")));
}

/** Whether one of them was installed from the same lockfile and patches. */
function hasDaemonModules(root) {
  const inputs = ["package-lock.json", "patches", "scripts/postinstall-patches.mjs"];
  const wanted = hashInputs(root, inputs);
  return daemonReleases().some((release) => hashInputs(release, inputs) === wanted);
}

/** One whose packages a run made, and that run: what the next ones can differ from. */
function madeModules() {
  const made = daemonReleases()
    .map((release) => ({ release, run: modulesRun(release) }))
    .filter(({ run: from }) => from !== null)
    .toSorted((a, b) => b.run - a.run);
  return made[0] ?? null;
}

/**
 * What GitHub builds for the commit in `root`, and what is left for here:
 * - `apps`: the workflow's jobs.
 * - `daemon`: whether this machine runs one, `modules` whether it needs new packages.
 * - `android`: "android" swaps JavaScript, "apk" is a whole build on GitHub, "here" one on this
 *   machine, null none.
 * - `ios`: `{ code, reason }` of fork-ios-ipa.mjs --plan; only code 0 is made from a job.
 */
export function planApps({ root, hosts, android = true, ios = true }) {
  const daemon = hosts.includes("local");
  const plan = { android: null, ios: null, daemon, modules: daemon && !hasDaemonModules(root) };
  if (android) {
    const { code, reason } = ask(root, "fork-android-apk.mjs");
    if (code !== 0 && code !== 6) throw new Error(`fork-android-apk.mjs --plan: ${reason}`);
    plan.android = code === 0 ? "android" : apkPlace();
    plan.androidReason = reason;
  }
  if (ios) {
    plan.ios = ask(root, "fork-ios-ipa.mjs");
    if (![0, 5, 6].includes(plan.ios.code)) {
      throw new Error(`fork-ios-ipa.mjs --plan: ${plan.ios.reason}`);
    }
  }
  plan.apps = [
    "mac",
    ...(plan.daemon ? ["daemon"] : []),
    ...(plan.modules ? ["modules"] : []),
    ...(plan.android && plan.android !== "here" ? [plan.android] : []),
    ...(plan.ios?.code === 0 ? ["ios"] : []),
  ];
  return plan;
}

/** Where a whole APK is built: on GitHub once the repo holds the two secrets, else here. */
function apkPlace() {
  const listed = ghJson("secret", "list", "--repo", REPO, "--json", "name");
  const names = new Set(listed.map(({ name }) => name));
  return Object.keys(APK_SECRETS).every((name) => names.has(name)) ? "apk" : "here";
}

/**
 * Starts the workflow for commit `sha`. Returns `{ runId, runUrl }`, or `{ problem }` in words. The
 * commit sits on a throwaway branch until `dropApps`.
 */
export async function startApps({ root, sha, id, apps, log, workflowRef = "main" }) {
  const ref = `${sha}:refs/heads/${appsBranch(id)}`;
  const push = spawnSync("git", ["push", "--quiet", "origin", ref], {
    cwd: root,
    encoding: "utf8",
  });
  if (push.status !== 0) {
    return { problem: `push failed: ${dispatchFailureReason(push.stderr, APPS_WORKFLOW)}` };
  }
  const which = ["--repo", REPO, "--ref", workflowRef];
  const modules = madeModules();
  const kept = { ...keptRuns({ apps: DELTA_APPS }), ...(modules && { modules: modules.run }) };
  const bases = JSON.stringify(kept);
  const inputs = [`sha=${sha}`, `build=${id}`, `apps=${JSON.stringify(apps)}`, `bases=${bases}`];
  const dispatch = gh(
    "workflow",
    "run",
    APPS_WORKFLOW,
    ...which,
    ...inputs.flatMap((input) => ["-f", input]),
  );
  if (!dispatch.ok) {
    dropApps({ id });
    return { problem: dispatchFailureReason(dispatch.err, APPS_WORKFLOW) };
  }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await sleep(2_000);
    const found = findRun(id);
    if (found) {
      log(`apps: building ${apps.join(", ")} in ${found.url}`);
      return { runId: found.databaseId, runUrl: found.url };
    }
  }
  dropApps({ id });
  return { problem: `the run "Fork apps ${id}" never appeared` };
}

function findRun(id) {
  const fields = "databaseId,displayTitle,url";
  const which = ["--repo", REPO, "--workflow", APPS_WORKFLOW, "--limit", "20"];
  const listed = gh("run", "list", ...which, "--json", fields);
  if (!listed.ok) return null;
  return JSON.parse(listed.out).find((one) => one.displayTitle === `Fork apps ${id}`) ?? null;
}

/** Deletes the run's branch, and stops the run when it still goes. */
export function dropApps({ id, runId = null }) {
  if (runId !== null) gh("run", "cancel", String(runId), "--repo", REPO);
  gh("api", "--method", "DELETE", `repos/${REPO}/git/refs/heads/${appsBranch(id)}`);
}

/** How the run stands: null while it goes, then whether every job passed. */
export function appsResult(runId) {
  const fields = "status,conclusion";
  const view = ghJson("run", "view", String(runId), "--repo", REPO, "--json", fields);
  return view.status === "completed" ? view.conclusion === "success" : null;
}

/**
 * Finishes every app of run `runId` into `dir`, each as soon as GitHub made it. Returns promises of
 * job results: `desktop`, `android` and `daemon` (null when not part of this build) and `iphone`,
 * whose code 5 or 6 means nothing was made here.
 */
export function takeApps({ jobs, runId, id, plan, dir }) {
  const finish = (name, app, { extra = [], ...options } = {}) => {
    const target = ["--run", String(runId), "--build", id, "--out", dir, ...extra];
    return jobs.build(name, "node", ["scripts/fork-apps.mjs", "take", app, ...target], options);
  };
  let iphone = null;
  if (plan.ios?.code === 0) iphone = finish("iphone", "ios", { notes: IPHONE_NOTES });
  else if (plan.ios) iphone = Promise.resolve({ name: "iphone", ok: false, ...plan.ios });
  return {
    desktop: finish("desktop", "mac"),
    android: plan.android && plan.android !== "here" ? finish("android", plan.android) : null,
    daemon: plan.daemon
      ? finish("remote local", "daemon", { extra: plan.modules ? ["--modules"] : [] })
      : null,
    iphone,
  };
}

/** Sends the apps to their releases as each is ready; `wanted` says which the feed will offer. */
export function uploadApps({ uploads, apps, wanted, id, dir }) {
  const files = appFiles(dir);
  if (wanted.mac) uploads.add(apps.desktop, MAC_RELEASE_TAG, macAssetName(id), files.mac);
  if (wanted.phone && apps.android) {
    uploads.add(apps.android, ANDROID_RELEASE_TAG, androidAssetName(id), files.apk);
  }
  if (apps.iphone) uploads.add(apps.iphone, IOS_RELEASE_TAG, iosAssetName(id), files.ipa);
}

// ---- The workflow's side -------------------------------------------------------------------------

const log = (message) => process.stderr.write(`[fork-apps] ${message}\n`);

const run = runner(log);

async function make({ root, app, id, base, out }) {
  const made = mkdtempSync(path.join(os.tmpdir(), "fork-apps-made-"));
  const commit = git(root, "rev-parse", "HEAD");
  if (app === "modules") {
    run("node", ["scripts/fork-prepare.mjs", "--install-only"], { cwd: root });
    const tar = path.join(made, MODULES);
    const files = packModules({ root, file: tar, run: Number(process.env.GITHUB_RUN_ID) });
    const difference = ({ old: oldTar, dir }) => {
      const old = path.join(made, "old");
      mkdirSync(old);
      run("tar", ["-xf", oldTar, "-C", old]);
      const { changed, removed } = writeModulesDelta({ root, files, old, dir });
      log(`${changed} files changed, ${removed} removed`);
      run("zstd", ["-q", "-T0", "-3", "--rm", path.join(dir, MODULES_CHANGED)]);
    };
    return ship({ app, tars: [tar], commit, base, out, log, difference });
  }
  const tars = build({ root, app, id, made }).map((name) => path.join(made, name));
  await ship({ app, tars, commit, base, out, log });
}

/** Builds `app` into the folder `made` and returns the names of its tars there. */
function build({ root, app, id, made }) {
  const pack = (name, cwd, ...what) => run("tar", ["-cf", path.join(made, name), ...what], { cwd });
  const timer = createTimer(log);
  // No install script and no compiler gets to see these: only the files, once they are needed.
  const secretFiles = Object.entries(APK_SECRETS).map(([name, file]) => {
    const value = process.env[name];
    delete process.env[name];
    return [file, value];
  });
  // The id sits in every app: the feed record it belongs to.
  const env = { ...process.env, PASEO_FORK_BUILD_ID: id };
  if (app === "mac") {
    // It prepares the checkout itself.
    run("scripts/fork-update.sh", ["--build-only"], {
      cwd: root,
      env: { ...env, PASEO_FORK_MAC_APP_OUT: made, PASEO_FORK_MAC_APP_UNSIGNED: UNSIGNED_MAC },
    });
    return [UNSIGNED_MAC];
  }
  run("node", ["scripts/fork-prepare.mjs"], { cwd: root });
  if (app === "daemon") {
    run("npm", ["run", "build:daemon-web-ui", "--", "--deps-built"], {
      cwd: root,
      env: { ...env, TMPDIR: metroTmpDir(root) },
    });
    // What the build wrote, whatever its folders are: all that git ignores, without the installed
    // packages and the app's own web export, which the daemon has a copy of.
    const built = git(
      root,
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    )
      .split("\n")
      .filter((name) => /^packages\/(?!app\/|desktop\/)/.test(name) && !/node_modules/.test(name));
    pack(DAEMON_BUILT, root, ...built);
    return [DAEMON_BUILT];
  }
  if (app === "apk") {
    const secrets = path.join(root, "packages/app/.secrets");
    mkdirSync(secrets, { recursive: true });
    // npm ci runs this too, but not when the kept packages fit. It downloads only what is missing.
    run("node", ["packages/react-native-enriched-markdown/postinstall.mjs"], { cwd: root });
    for (const [file, value] of secretFiles) writeFileSync(path.join(secrets, file), value);
    const apk = path.join(os.tmpdir(), "whole.apk");
    try {
      run("node", ["scripts/fork-android-apk.mjs", "--full", "--out", apk], { cwd: root, env });
    } finally {
      rmSync(secrets, { recursive: true });
      rmSync(path.join(root, "packages/app/android/app/google-services.json"), { force: true });
    }
    // What the script keeps for JavaScript-only builds holds the APK and all that checks it.
    pack(APK_SHELL, path.join(os.homedir(), ".cache/paseo-fork-shell/android"), ".");
    return [APK_SHELL];
  }
  const js = bundleApp({
    root,
    platform: app,
    out: path.join(made, "js"),
    env: {
      ...env,
      APP_VARIANT: "development",
      PASEO_FORK_BUILD_SHA: git(root, "rev-parse", "HEAD"),
      PASEO_IGNORE_SECRETS: "1",
    },
    timer,
    log,
  });
  const parts = path.join(made, "parts");
  mkdirSync(parts);
  renameSync(js.bundle, path.join(parts, "bundle.hbc"));
  renameSync(js.assets, path.join(parts, "assets"));
  renameSync(js.appConfig, path.join(parts, "app.config"));
  pack(PHONE_JS, parts, ".");
  log(`\n${timer.table()}`);
  return [PHONE_JS];
}

// ---- The build host's side -----------------------------------------------------------------------

/**
 * What fork-remote-daemon.sh takes the daemon's packages from: a folder with them all, made out of
 * an earlier run's and the difference, or run `runId`'s whole tar.
 */
async function takeModules({ runId, head, work, timer }) {
  const receiveInto = async (name, base) => {
    const dir = path.join(work, name);
    mkdirSync(dir);
    const got = await receive({ app: "modules", runId, dir, base, timer, log });
    if (got.commit !== head) throw new Error(`GitHub installed ${got.commit}, not ${head}`);
    return { dir, whole: got.whole };
  };
  const made = madeModules();
  const first = await receiveInto("modules", made?.run);
  if (first.whole) return path.join(first.dir, `${MODULES}.zst`);
  try {
    const target = path.join(work, "modules-new");
    mkdirSync(target);
    run("zstd", ["-q", "-d", "--rm", path.join(first.dir, `${MODULES_CHANGED}.zst`)]);
    timer.run("put the packages together", () =>
      applyModulesDelta({ base: made.release, dir: first.dir, target }),
    );
    return target;
  } catch (error) {
    log(`taking all packages: ${error.message}`);
    const { dir } = await receiveInto("modules-whole", null);
    return path.join(dir, `${MODULES}.zst`);
  }
}

async function take({ root, app, runId, id, out, modules }) {
  const timer = createTimer(log);
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(path.join(out, `take-${app}-`));
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  const plain = DELTA_APPS.includes(app);
  const { commit } = await receive({ app, runId, dir: work, plain, timer, log });
  const head = git(root, "rev-parse", "HEAD");
  if (commit !== head) throw new Error(`GitHub built ${commit}, this checkout is ${head}`);

  const packages = modules ? [await takeModules({ runId, head, work, timer })] : [];

  const env = { ...process.env, PASEO_FORK_BUILD_ID: id };
  const files = appFiles(out);
  const file = (name) => path.join(work, name);
  const daemon = ["scripts/fork-remote-daemon.sh", "local", "build", "--head"];
  const unpacked = (name) => {
    const dir = file("files");
    mkdirSync(dir);
    run("tar", ["-xf", file(name), "-C", dir]);
    return dir;
  };
  const finish = {
    mac: () => [
      "node",
      "scripts/fork-mac-sign.mjs",
      "--unsigned",
      file(UNSIGNED_MAC),
      "--out",
      out,
    ],
    daemon: () => [...daemon, file(DAEMON_BUILT), ...packages],
    android: () => [...androidApk, "--js", unpacked(PHONE_JS)],
    apk: () => [...androidApk, "--shell", unpacked(`${APK_SHELL}.zst`)],
    ios: () => {
      const iosIpa = ["node", "scripts/fork-ios-ipa.mjs", "--out", files.iphoneDir];
      return [...iosIpa, "--js", unpacked(PHONE_JS)];
    },
  }[app];
  const androidApk = ["node", "scripts/fork-android-apk.mjs", "--out", files.apk];
  const [command, ...commandArgs] = finish();
  const status = timer.run("finish", () => {
    log(`${command} ${commandArgs.join(" ")}`);
    return spawnSync(command, commandArgs, { cwd: root, env, stdio: ["ignore", 2, 2] }).status;
  });
  if (plain) {
    const tar = readdirSync(work).find((name) => name.endsWith(".tar"));
    keep({ app, run: Number(runId), tar: file(tar) });
  }
  // A script that stops says why in its last line, and fork-build.mjs reads the log's.
  if (status === 0) log(`\n${timer.table()}`);
  return status ?? 1;
}

if (isMainModule(import.meta.url)) {
  const { values: args, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      run: { type: "string" },
      build: { type: "string" },
      out: { type: "string" },
      base: { type: "string" },
      modules: { type: "boolean", default: false },
    },
  });
  const [command, app] = positionals;
  const root = gitRoot();
  if (command === "make") {
    await make({ root, app, id: args.build, base: args.base, out: path.resolve(args.out) });
  } else if (command === "take") {
    try {
      const { run: runId, build: id, modules } = args;
      const out = path.resolve(args.out);
      process.exitCode = await take({ root, app, runId, id, out, modules });
    } catch (error) {
      log(error.message);
      process.exitCode = 1;
    }
  } else if (command === "plan") {
    process.stdout.write(`${JSON.stringify(planApps({ root, hosts: ["local"] }), null, 2)}\n`);
  } else {
    process.stderr.write("usage: fork-apps.mjs make|take|plan, see the top of the file\n");
    process.exitCode = 2;
  }
}
