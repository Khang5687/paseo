#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Brings a checkout's node_modules and built workspace packages up to date, skipping each part
// whose inputs match its last successful run. The fork build scripts call this in place of
// `npm ci && npm run build:server && npm run build:plugin`.
//
//   node scripts/fork-prepare.mjs            install and build what changed (in the cwd's checkout)
//   node scripts/fork-prepare.mjs --install-only   leave the packages unbuilt (fork-ios-ipa.yml)
//   node scripts/fork-prepare.mjs --dry-run  say what would run; change nothing
//   node scripts/fork-prepare.mjs --keys     print install=<hash> and packages=<hash>, the inputs of
//                                            the two parts below; fork-check.yml keys its caches by
//                                            them, and the stamps inside a restored cache make the
//                                            normal run skip that part
//
// install   npm ci, when package-lock.json, patches/, the postinstall script, Node or npm differ
//           from the last install. Stamp: node_modules/.fork-install-stamp (npm ci deletes it).
// packages  build:server:clean (highlight, protocol, client, relay, plugin, server, cli) plus
//           expo-two-way-audio, which covers build:server, build:plugin and build:app-deps. Runs
//           when the install, the root build config or any package source (tracked or untracked,
//           not ignored) differs from the last build, or an output directory is missing.
//           Stamp: node_modules/.fork-packages-stamp.
//
// A per-checkout lock makes a second caller wait instead of reinstalling under the first. With work
// to do, the whole script first waits for its turn in `heavy` (fork-heavy.mjs). The install and the
// builds stop when this script is stopped, or the process FORK_OWNER_PID names is gone.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  acquireLock,
  BUILT_PACKAGES,
  createTimer,
  gitRoot,
  hashInputs,
  INSTALL_INPUTS,
  PACKAGE_INPUTS,
  readStamp,
  runForOwner,
} from "./fork-build-lib.mjs";
import { waitForTurn } from "./fork-heavy.mjs";

const { values: args } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    "install-only": { type: "boolean", default: false },
    keys: { type: "boolean", default: false },
  },
});

const log = (message) => process.stderr.write(`[fork-prepare] ${message}\n`);
const root = gitRoot();
const timer = createTimer(log);

async function run(command, commandArgs) {
  log(`${command} ${commandArgs.join(" ")}`);
  const owner = Number(process.env.FORK_OWNER_PID);
  // Build output goes to stderr so callers' stdout stays theirs.
  const options = { owner, cwd: root, stdio: ["ignore", 2, 2] };
  const status = await runForOwner(command, commandArgs, options);
  if (status !== 0) {
    log(`${command} ${commandArgs.join(" ")} failed (exit ${status})`);
    process.exit(1);
  }
}

const installStamp = path.join(root, "node_modules", ".fork-install-stamp");
const packagesStamp = path.join(root, "node_modules", ".fork-packages-stamp");

/** A new file: the old one can be read-only, or shared with the worktree store. */
function writeStamp(stamp, key) {
  rmSync(stamp, { force: true });
  writeFileSync(stamp, key);
}

const npmVersion = spawnSync("npm", ["--version"], { cwd: root, encoding: "utf8" }).stdout.trim();
const installKey = timer.run("hash install inputs", () =>
  hashInputs(root, INSTALL_INPUTS, [
    `node ${process.version} ${process.platform}-${process.arch}`,
    `npm ${npmVersion}`,
  ]),
);
const packagesKey = timer.run("hash package sources", () =>
  hashInputs(root, PACKAGE_INPUTS, [installKey]),
);
if (args.keys) {
  process.stdout.write(`install=${installKey}\npackages=${packagesKey}\n`);
  process.exit(0);
}
const missingOutputs = () =>
  Object.entries(BUILT_PACKAGES)
    .map(([name, out]) => `packages/${name}/${out}`)
    .filter((dir) => !existsSync(path.join(root, dir)));
const isInstalled = () => readStamp(installStamp) === installKey;
const areBuilt = () => readStamp(packagesStamp) === packagesKey && missingOutputs().length === 0;

if (!args["dry-run"] && !(isInstalled() && (args["install-only"] || areBuilt()))) {
  process.env.FORK_OWNER_PID ??= String(process.pid);
  waitForTurn();
}

const release = args["dry-run"]
  ? () => {}
  : acquireLock(
      path.join(
        path.resolve(
          root,
          spawnSync("git", ["rev-parse", "--git-dir"], {
            cwd: root,
            encoding: "utf8",
          }).stdout.trim(),
        ),
        "fork-prepare.lock",
      ),
      log,
    );

const installFresh = isInstalled();
if (installFresh) {
  timer.record("npm ci", 0, "skipped: lockfile and Node unchanged");
} else if (args["dry-run"]) {
  timer.record("npm ci", 0, "would run");
} else {
  await timer.run("npm ci", () =>
    run("node", ["scripts/npm-retry.mjs", "ci", "--no-audit", "--no-fund"]),
  );
  writeStamp(installStamp, installKey);
}

const packagesFresh = areBuilt();
if (args["install-only"]) {
  timer.record("build packages", 0, "skipped: --install-only");
} else if (packagesFresh) {
  timer.record("build packages", 0, "skipped: sources unchanged");
} else if (args["dry-run"]) {
  timer.record(
    "build packages",
    0,
    `would run${missingOutputs().length > 0 ? ` (missing ${missingOutputs().join(", ")})` : ""}`,
  );
} else {
  await timer.run("build packages", async () => {
    await run("npm", ["run", "build:server:clean"]);
    await run("npm", ["run", "build", "--workspace=@getpaseo/expo-two-way-audio"]);
  });
  writeStamp(packagesStamp, packagesKey);
}

release();
process.stderr.write(`${timer.table()}\n`);
