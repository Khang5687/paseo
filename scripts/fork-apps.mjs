#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// GitHub builds the apps, this machine signs them. .github/workflows/fork-apps.yml runs one job per
// app; the parts that need a signing key, the kept APK or this machine's daemon folder happen here,
// in seconds and with little memory. See "Built on GitHub" in docs/fork-updates.md.
//
//   node scripts/fork-apps.mjs make <app> --build <id> --out <dir>
//       a workflow job: builds the app of this checkout, unsigned, into <dir>
//   node scripts/fork-apps.mjs take <app> --run <run id> --build <id> --out <dir>
//       on the build host, in a checkout of the same commit: waits for that job, downloads what it
//       made, checks it, and finishes the app into <dir>
//   node scripts/fork-apps.mjs plan
//       says which jobs this checkout's commit needs, and why
//
// Apps: mac, daemon, daemon-full (with its node_modules, for a new lockfile), android and ios (only
// the JavaScript), apk (the whole Android app).
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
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
import { IOS_RELEASE_TAG, iosAssetName } from "./fork-ios-publish.mjs";
import { bundleApp } from "./fork-js-bundle.mjs";
import { MAC_RELEASE_TAG, macAssetName } from "./fork-mac-publish.mjs";
import { metroTmpDir } from "./fork-metro-cache.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { sha256File } from "./fork-updates-feed.mjs";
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
const UNSIGNED_MAC = "Paseo-mac-unsigned.tar.zst";
const DAEMON_BUILT = "daemon-built.tar.zst";
const DAEMON_MODULES = "daemon-modules.tar.zst";
const PHONE_JS = "js.tar.zst";
const APK_SHELL = "shell.tar.zst";

const appsBranch = (id) => `fork-apps/${id}`;
const git = (cwd, ...gitArgs) => execFileSync("git", gitArgs, { cwd, encoding: "utf8" }).trim();

function gh(...ghArgs) {
  const done = spawnSync("gh", ghArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: done.status === 0, out: done.stdout ?? "", err: `${done.stderr ?? ""}` };
}

function ghJson(...ghArgs) {
  const done = gh(...ghArgs);
  if (!done.ok) throw new Error(`gh ${ghArgs[0]} ${ghArgs[1]}: ${done.err.trim()}`);
  return JSON.parse(done.out);
}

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

/** Whether a daemon folder on this machine was installed from the same lockfile and patches. */
function hasDaemonModules(root) {
  const releases = path.join(os.homedir(), "paseo-fork/releases");
  const inputs = ["package-lock.json", "patches", "scripts/postinstall-patches.mjs"];
  const wanted = hashInputs(root, inputs);
  return (existsSync(releases) ? readdirSync(releases) : []).some(
    (name) =>
      existsSync(path.join(releases, name, ".fork-built")) &&
      hashInputs(path.join(releases, name), inputs) === wanted,
  );
}

/**
 * What GitHub builds for the commit in `root`, and what is left for here:
 * - `apps`: the workflow's jobs.
 * - `android`: "android" swaps JavaScript, "apk" is a whole build on GitHub, "here" one on this
 *   machine, null none.
 * - `ios`: `{ code, reason }` of fork-ios-ipa.mjs --plan; only code 0 is made from a job.
 */
export function planApps({ root, hosts, android = true, ios = true }) {
  const plan = { android: null, daemon: null, ios: null };
  if (android) {
    const { code, reason } = ask(root, "fork-android-apk.mjs");
    if (code !== 0 && code !== 6) throw new Error(`fork-android-apk.mjs --plan: ${reason}`);
    plan.android = code === 0 ? "android" : apkPlace();
    plan.androidReason = reason;
  }
  if (hosts.includes("local")) plan.daemon = hasDaemonModules(root) ? "daemon" : "daemon-full";
  if (ios) {
    plan.ios = ask(root, "fork-ios-ipa.mjs");
    if (![0, 5, 6].includes(plan.ios.code)) {
      throw new Error(`fork-ios-ipa.mjs --plan: ${plan.ios.reason}`);
    }
  }
  plan.apps = [
    "mac",
    ...(plan.daemon ? [plan.daemon] : []),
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
  const inputs = [`sha=${sha}`, `build=${id}`, `apps=${JSON.stringify(apps)}`];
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
  const finish = (name, app, options) =>
    jobs.build(
      name,
      "node",
      ["scripts/fork-apps.mjs", "take", app, "--run", String(runId), "--build", id, "--out", dir],
      options,
    );
  let iphone = null;
  if (plan.ios?.code === 0) iphone = finish("iphone", "ios", { notes: IPHONE_NOTES });
  else if (plan.ios) iphone = Promise.resolve({ name: "iphone", ok: false, ...plan.ios });
  return {
    desktop: finish("desktop", "mac"),
    android: plan.android && plan.android !== "here" ? finish("android", plan.android) : null,
    daemon: plan.daemon ? finish("remote local", plan.daemon) : null,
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

function run(command, commandArgs, options = {}) {
  log(`${command} ${commandArgs.join(" ")}`);
  const done = spawnSync(command, commandArgs, { stdio: ["ignore", 2, 2], ...options });
  if (done.status !== 0) throw new Error(`${command} ${commandArgs[0]} failed (${done.status})`);
}

const pack = (file, cwd, ...what) =>
  run("tar", ["-I", "zstd -T0 -3", "-cf", file, ...what], { cwd });
const unpack = (file, cwd) => run("tar", ["-I", "zstd -d", "-xf", file, "-C", cwd]);

function make({ root, app, id, out }) {
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "commit"), `${git(root, "rev-parse", "HEAD")}\n`);
  const timer = createTimer(log);
  // The id sits in every app: the feed record it belongs to.
  const env = { ...process.env, PASEO_FORK_BUILD_ID: id };
  if (app === "mac") {
    // It prepares the checkout itself.
    run("scripts/fork-update.sh", ["--build-only"], {
      cwd: root,
      env: { ...env, PASEO_FORK_MAC_APP_OUT: out, PASEO_FORK_MAC_APP_UNSIGNED: UNSIGNED_MAC },
    });
    return;
  }
  run("node", ["scripts/fork-prepare.mjs"], { cwd: root });
  if (app === "daemon" || app === "daemon-full") {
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
    pack(path.join(out, DAEMON_BUILT), root, ...built);
    if (app === "daemon") return;
    const modules = readdirSync(path.join(root, "packages"))
      .map((name) => `packages/${name}/node_modules`)
      .filter((name) => existsSync(path.join(root, name)));
    pack(path.join(out, DAEMON_MODULES), root, "node_modules", ...modules);
    return;
  }
  if (app === "apk") {
    const secrets = path.join(root, "packages/app/.secrets");
    mkdirSync(secrets, { recursive: true });
    for (const [name, file] of Object.entries(APK_SECRETS)) {
      writeFileSync(path.join(secrets, file), env[name]);
      delete env[name];
    }
    const apk = path.join(os.tmpdir(), "whole.apk");
    run("node", ["scripts/fork-android-apk.mjs", "--full", "--out", apk], { cwd: root, env });
    // What the script keeps for JavaScript-only builds holds the APK and all that checks it.
    pack(
      path.join(out, APK_SHELL),
      path.join(os.homedir(), ".cache/paseo-fork-shell/android"),
      ".",
    );
    return;
  }
  const work = mkdtempSync(path.join(os.tmpdir(), "fork-apps-js-"));
  const made = bundleApp({
    root,
    platform: app,
    out: path.join(work, "made"),
    env: {
      ...env,
      APP_VARIANT: "development",
      PASEO_FORK_BUILD_SHA: git(root, "rev-parse", "HEAD"),
      PASEO_IGNORE_SECRETS: "1",
    },
    timer,
    log,
  });
  const ship = path.join(work, "ship");
  mkdirSync(ship);
  renameSync(made.bundle, path.join(ship, "bundle.hbc"));
  renameSync(made.assets, path.join(ship, "assets"));
  renameSync(made.appConfig, path.join(ship, "app.config"));
  pack(path.join(out, PHONE_JS), ship, ".");
  log(`\n${timer.table()}`);
}

// ---- The build host's side -----------------------------------------------------------------------

/** Waits for the job's artifact and returns GitHub's record of it; throws when the job failed. */
async function waitForArtifact({ runId, app }) {
  const which = `repos/${REPO}/actions/runs/${runId}`;
  const deadline = Date.now() + 60 * 60_000;
  let failures = 0;
  while (Date.now() < deadline) {
    try {
      const { artifacts } = ghJson("api", `${which}/artifacts?name=${app}`);
      if (artifacts.length > 0) return artifacts[0];
      const { jobs } = ghJson("api", `${which}/jobs?per_page=30`);
      const job = jobs.find(({ name }) => name === app);
      failures = 0;
      if (job?.status === "completed" && job.conclusion !== "success") {
        throw new Error(`the job ended ${job.conclusion}: ${job.html_url}`, { cause: "job" });
      }
    } catch (error) {
      if (error.cause === "job" || (failures += 1) >= 30) throw error;
      log(error.message);
    }
    await sleep(10_000);
  }
  throw new Error(`no ${app} after an hour`);
}

/** Downloads the artifact, checks GitHub's sha256 of it, and unpacks the zip into `dir`. */
async function download(artifact, dir) {
  const zip = path.join(dir, "artifact.zip");
  const target = openSync(zip, "w");
  const from = `repos/${REPO}/actions/artifacts/${artifact.id}/zip`;
  const { status } = spawnSync("gh", ["api", from], { stdio: ["ignore", target, 2] });
  closeSync(target);
  if (status !== 0) throw new Error(`gh api ${from} failed (${status})`);
  const sha256 = `sha256:${await sha256File(zip)}`;
  if (sha256 !== artifact.digest) throw new Error(`${sha256}, but GitHub has ${artifact.digest}`);
  run("unzip", ["-q", zip, "-d", dir]);
  rmSync(zip);
}

async function take({ root, app, runId, id, out }) {
  const timer = createTimer(log);
  const started = Date.now();
  const artifact = await waitForArtifact({ runId, app });
  timer.record("wait for GitHub", (Date.now() - started) / 1000);
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(path.join(out, `take-${app}-`));
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  const downloading = Date.now();
  await download(artifact, work);
  const megabytes = `${(artifact.size_in_bytes / 1024 ** 2).toFixed(0)} MB`;
  timer.record("download", (Date.now() - downloading) / 1000, megabytes);
  const made = readFileSync(path.join(work, "commit"), "utf8").trim();
  const head = git(root, "rev-parse", "HEAD");
  if (made !== head) throw new Error(`GitHub built ${made}, this checkout is ${head}`);

  const env = { ...process.env, PASEO_FORK_BUILD_ID: id };
  const files = appFiles(out);
  const file = (name) => path.join(work, name);
  const daemon = ["scripts/fork-remote-daemon.sh", "local", "build", "--head"];
  const unpacked = (name) => {
    const dir = file("files");
    mkdirSync(dir);
    unpack(file(name), dir);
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
    daemon: () => [...daemon, file(DAEMON_BUILT)],
    "daemon-full": () => [...daemon, file(DAEMON_BUILT), file(DAEMON_MODULES)],
    android: () => [...androidApk, "--js", unpacked(PHONE_JS)],
    apk: () => [...androidApk, "--shell", unpacked(APK_SHELL)],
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
  // A script that stops says why in its last line, and fork-build.mjs reads the log's.
  if (status === 0) log(`\n${timer.table()}`);
  return status ?? 1;
}

if (isMainModule(import.meta.url)) {
  const { values: args, positionals } = parseArgs({
    allowPositionals: true,
    options: { run: { type: "string" }, build: { type: "string" }, out: { type: "string" } },
  });
  const [command, app] = positionals;
  const root = gitRoot();
  if (command === "make") {
    make({ root, app, id: args.build, out: path.resolve(args.out) });
  } else if (command === "take") {
    try {
      const target = { runId: args.run, id: args.build, out: path.resolve(args.out) };
      process.exitCode = await take({ root, app, ...target });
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
