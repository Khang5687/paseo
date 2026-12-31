#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Builds the Linux x64 AppImage and deb of one commit for a fork release (docs/fork-releases.md).
//
//   node scripts/fork-release-linux.mjs --sha <commit> --out <dir>
//
// It works in its own clean checkout of the commit (a detached git worktree under
// ~/.cache/paseo-fork-release/), never in the checkout it runs from, so no uncommitted edit or
// stale dist/ gets into the app. `npm ci` and the build run under `heavy` (one big job at a time,
// memory capped). The checkout, about 3 GB with node_modules, is deleted when the build ends,
// whether it worked or not. No smoke launch: this host has no desktop session.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { freeGb, gitRoot, MIN_FREE_GB } from "./fork-build-lib.mjs";
import { ASSETS } from "./fork-release-lib.mjs";

const { values: args } = parseArgs({
  options: { sha: { type: "string" }, out: { type: "string" } },
});
const log = (message) => process.stderr.write(`[fork-release-linux] ${message}\n`);
const fail = (message) => {
  log(message);
  process.exit(1);
};

if (!args.sha || !args.out)
  fail("usage: node scripts/fork-release-linux.mjs --sha <commit> --out <dir>");
if (process.platform !== "linux" || process.arch !== "x64") fail("runs on Linux x64 only");
const free = freeGb(os.homedir());
if (free < MIN_FREE_GB)
  fail(`${free.toFixed(1)} GB free, below ${MIN_FREE_GB} GB; free disk space and rerun.`);

const root = gitRoot();
const tree = path.join(
  os.homedir(),
  ".cache",
  "paseo-fork-release",
  `linux-${args.sha.slice(0, 9)}`,
);
const out = path.resolve(args.out);

function cleanup() {
  spawnSync("git", ["worktree", "remove", "--force", tree], { cwd: root, stdio: "ignore" });
  rmSync(tree, { recursive: true, force: true });
  spawnSync("git", ["worktree", "prune"], { cwd: root, stdio: "ignore" });
}

function step(name, command, commandArgs, options = {}) {
  const started = Date.now();
  log(`${name}: ${command} ${commandArgs.join(" ")}`);
  const done = spawnSync(command, commandArgs, { cwd: tree, stdio: ["ignore", 2, 2], ...options });
  if (done.status !== 0) {
    cleanup();
    fail(`${name} failed (exit ${done.status ?? done.signal})`);
  }
  log(`${name}: ${Math.round((Date.now() - started) / 1000)}s`);
}

cleanup();
mkdirSync(path.dirname(tree), { recursive: true });
const added = spawnSync("git", ["worktree", "add", "--detach", tree, args.sha], {
  cwd: root,
  stdio: ["ignore", 2, 2],
});
if (added.status !== 0) fail(`git worktree add ${args.sha} failed`);

// The smoke launch needs a display; it stays off. Everything else is upstream's Linux job.
// Node's default heap here is about 2 GB, which the server's tsc build outgrows
// (2026-12-01 release: "Reached heap limit ... JavaScript heap out of memory" at 2030 MB).
const env = {
  ...process.env,
  PASEO_DESKTOP_SMOKE: "",
  NODE_OPTIONS: [process.env.NODE_OPTIONS, "--max-old-space-size=6144"].filter(Boolean).join(" "),
};
step("npm ci", "heavy", ["node", "scripts/npm-retry.mjs", "ci"], { env });
step(
  "build desktop",
  "heavy",
  [
    "npm",
    "run",
    "build:desktop",
    "--",
    "--publish",
    "never",
    "--x64",
    "--linux",
    "AppImage",
    "deb",
  ],
  { env },
);

const release = path.join(tree, "packages/desktop/release");
const wanted = ASSETS.filter((asset) => asset.key.startsWith("linux"));
const built = existsSync(release) ? readdirSync(release) : [];
mkdirSync(out, { recursive: true });
const copied = [];
for (const asset of wanted) {
  const name = built.find((file) => asset.match.test(file));
  if (!name) {
    cleanup();
    fail(`electron-builder made no ${asset.label} (${built.join(", ") || "no files"})`);
  }
  copyFileSync(path.join(release, name), path.join(out, name));
  copied.push(`${name} ${(statSync(path.join(out, name)).size / 1024 ** 2).toFixed(0)} MB`);
}
cleanup();
log(`done: ${copied.join(", ")}`);
