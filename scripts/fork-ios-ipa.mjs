#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// The iPhone app without a Mac: puts this commit's JavaScript into the newest published IPA when
// nothing else in the app changed since it was built (fork-native-key.mjs). The IPA is unsigned, so
// swapping files is enough; the store on the phone signs it. See "JavaScript-only builds" in
// docs/fork-updates.md. fork-build.mjs runs it, then fork-ios-publish.mjs once the check is green.
//
//   node scripts/fork-ios-ipa.mjs --out <dir>   writes <dir>/Paseo.ipa
//   --base <dir>   use the IPA and paseo-ios-source.json in this folder instead of the release
//   --js <dir>     use the JavaScript GitHub made from this commit (fork-apps.mjs)
//   --plan         only say what it would do, with the exit codes below
//
// Exit codes: 0 made, 5 no phone file changed since the published build, 6 it needs a full build
// (fork-ios-ipa.yml on GitHub's macOS runners; the reason is printed), 1 something failed.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { createTimer, gitRoot, IOS_IPA_WORKFLOW } from "./fork-build-lib.mjs";
import {
  checkInfo,
  fetchPublishedSource,
  IOS_DISPLAY_NAME,
  IOS_SOURCE_NAME,
  planIos,
  readIpaInfo,
} from "./fork-ios-publish.mjs";
import { bundleApp, hermesVersion, readTree } from "./fork-js-bundle.mjs";
import { runGh } from "./fork-mac-publish.mjs";
import { nativeChanges, uncommitted } from "./fork-native-key.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { sha256File } from "./fork-updates-feed.mjs";
import { readEntries, readEntry, rewriteZip } from "./fork-zip.mjs";

const { values: args } = parseArgs({
  options: {
    out: { type: "string" },
    base: { type: "string" },
    js: { type: "string" },
    plan: { type: "boolean", default: false },
  },
});
if (!args.out && !args.plan) {
  process.stderr.write("usage: node scripts/fork-ios-ipa.mjs --plan | --out <dir>\n");
  process.exit(2);
}

const log = (message) => process.stderr.write(`[fork-ios-ipa] ${message}\n`);
const root = gitRoot();
const timer = createTimer(log);
const cache = path.join(os.homedir(), ".cache", "paseo-fork-shell", "ios");
const stop = (code, reason) => {
  log(reason);
  process.exit(code);
};
const fullBuild = (reason) => stop(6, `full build: ${reason}`);

/** Why a run on GitHub could still publish an older app over this one, or null. */
function runningOnGithub() {
  for (const status of ["in_progress", "queued"]) {
    const runs = JSON.parse(
      runGh([
        "run",
        "list",
        "--repo",
        REPO,
        "--workflow",
        IOS_IPA_WORKFLOW,
        "--status",
        status,
        "--json",
        "displayTitle",
      ]),
    );
    // A test- run publishes nothing.
    const run = runs.find(({ displayTitle }) => !displayTitle.includes(" test-"));
    if (run) return `"${run.displayTitle}" is ${status} on GitHub`;
  }
  return null;
}

/** The published IPA, downloaded once and checked against the source's sha256. */
async function publishedIpa(version) {
  const file = path.join(cache, `${version.sha256}.ipa`);
  if (existsSync(file)) return file;
  mkdirSync(cache, { recursive: true });
  const partial = `${file}.partial`;
  const response = await fetch(version.downloadURL);
  if (!response.ok) throw new Error(`${version.downloadURL}: HTTP ${response.status}`);
  writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
  const sha256 = await sha256File(partial);
  if (sha256 !== version.sha256) throw new Error(`${version.downloadURL}: sha256 is ${sha256}`);
  renameSync(partial, file);
  return file;
}

if (uncommitted(root)) fullBuild("uncommitted changes");
const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const previous = args.base
  ? JSON.parse(readFileSync(path.join(args.base, IOS_SOURCE_NAME), "utf8"))
  : await fetchPublishedSource();
const plan = planIos({ root, previous, sha, force: Boolean(args.base) });
if (!plan.build) stop(5, `nothing to build: ${plan.reason}`);
const base = previous?.paseoFork?.sha;
if (!base) fullBuild(plan.reason);
const known = spawnSync("git", ["cat-file", "-e", `${base}^{commit}`], { cwd: root }).status === 0;
if (!known) fullBuild(`the published build's commit ${base} is not in this clone`);
const changed = nativeChanges(root, base, sha, "ios");
if (changed.length > 0) {
  fullBuild(
    `${changed.length} native input(s) changed since ${base.slice(0, 9)}: ${changed.slice(0, 5).join(", ")}`,
  );
}
if (!args.base) {
  const running = runningOnGithub();
  if (running) fullBuild(running);
}
if (args.plan) stop(0, `only JavaScript changed since ${base.slice(0, 9)}`);

const ipa = args.base
  ? path.join(
      args.base,
      readdirSync(args.base).find((name) => name.endsWith(".ipa")),
    )
  : await publishedIpa(previous.apps[0].versions[0]);
const shell = readFileSync(ipa);
const names = readEntries(shell).map((entry) => entry.name);
const bundleName = names.find((name) => /^Payload\/[^/]+\.app\/main\.jsbundle$/.test(name));
if (!bundleName) throw new Error(`${ipa} has no main.jsbundle`);
const app = bundleName.slice(0, -"main.jsbundle".length);

checkInfo(readIpaInfo(shell));

const work = mkdtempSync(path.join(os.tmpdir(), "fork-ios-ipa-"));
try {
  // The workflow's environment: the development variant, no secret files, no build time.
  const { PASEO_FORK_BUILD_TIME: _time, ...rest } = process.env;
  const env = {
    ...rest,
    APP_VARIANT: "development",
    PASEO_FORK_BUILD_SHA: sha,
    PASEO_IGNORE_SECRETS: "1",
  };
  const made = args.js
    ? {
        bundle: path.join(args.js, "bundle.hbc"),
        assets: path.join(args.js, "assets"),
        appConfig: path.join(args.js, "app.config"),
      }
    : bundleApp({ root, platform: "ios", out: path.join(work, "js"), env, timer, log });
  const bundle = readFileSync(made.bundle);
  if (hermesVersion(bundle) !== hermesVersion(readEntry(shell, bundleName))) {
    fullBuild("the bytecode version changed");
  }
  timer.run("swap", () => {
    mkdirSync(args.out, { recursive: true });
    const target = path.join(args.out, "Paseo.ipa");
    // The app's `assets/` holds only what the bundle put there; all of it goes and comes anew.
    const add = [
      { name: bundleName, data: bundle },
      { name: `${app}EXConstants.bundle/app.config`, data: readFileSync(made.appConfig) },
      ...readTree(made.assets).map(({ name, data }) => ({ name: `${app}${name}`, data })),
    ];
    for (const { name } of add.slice(0, 2)) {
      if (!names.includes(name)) throw new Error(`the published app has no ${name}`);
    }
    rewriteZip({
      source: ipa,
      target,
      drop: (name) => name.startsWith(`${app}assets/`) && !name.endsWith("/"),
      add,
    });
  });
  if (!args.base) {
    // This IPA is the next build's base once it is published, so it needs no download then.
    const made256 = await sha256File(path.join(args.out, "Paseo.ipa"));
    for (const name of readdirSync(cache)) {
      if (path.join(cache, name) !== ipa) rmSync(path.join(cache, name), { force: true });
    }
    copyFileSync(path.join(args.out, "Paseo.ipa"), path.join(cache, `${made256}.ipa`));
  }
  log(
    `only JavaScript changed since ${base.slice(0, 9)}: swapped into the published ${IOS_DISPLAY_NAME} app`,
  );
  process.stderr.write(`${timer.table()}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
