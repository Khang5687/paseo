#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Builds the ready PRs before anyone says "build it". A user systemd timer on the build host
// (paseo-fork-stage.timer, every 30 s) runs this; see "Built before you ask" in
// docs/fork-updates.md.
//
//   node scripts/fork-stage.mjs              one look: build ahead when the ready PRs are new
//   node scripts/fork-stage.mjs --now        the same, without waiting for the list to settle
//   node scripts/fork-stage.mjs list         the ready PRs in merge order, as fork-build arguments
//   node scripts/fork-stage.mjs install      write the timer and service units and enable the timer
//   node scripts/fork-stage.mjs uninstall    disable and remove them
//
// A look costs two GitHub calls, and none when the handoff file has no ready entry. It builds when
// the ready PRs, their commits and main are the same as a look ago, no fork build runs, and there
// is memory and disk for it. The build is `fork-build.mjs --stage` in ../paseo-stage, a worktree of
// its own that keeps its node_modules, on a detached commit: it merges, checks and builds
// everything, and pushes, publishes and switches nothing. When the list changes meanwhile it is
// stopped, and the next look starts over. A list that failed is not tried again; "build it" then
// builds as always.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { freeGb } from "./fork-build-lib.mjs";
import { REPO } from "./fork-release-lib.mjs";
import {
  discardStage,
  openPrs,
  readJson,
  readyPrs,
  RETRY_STAGE,
  STAGE_FILE,
  STAGE_TRY_FILE,
  STAGE_UNIT,
  stageKey,
  writeJson,
} from "./fork-stage-lib.mjs";

// The four builds together peak near 12 GB; the disk holds two of everything.
const MIN_MEMORY_GB = 14;
const MIN_DISK_GB = 25;

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { now: { type: "boolean", default: false } },
});
const log = (message) => process.stderr.write(`[fork-stage] ${message}\n`);
const handoff = process.env.PASEO_FORK_HANDOFF ?? path.join(os.homedir(), "git/paseo-HANDOFF.md");
const here = path.resolve(import.meta.dirname, "..");
const git = (cwd, gitArgs) => {
  const done = spawnSync("git", gitArgs, { cwd, encoding: "utf8" });
  if (done.status !== 0) throw new Error(`git ${gitArgs.join(" ")}: ${done.stderr.trim()}`);
  return done.stdout.trim();
};
const mainCheckout = path.dirname(
  path.resolve(here, git(here, ["rev-parse", "--path-format=absolute", "--git-common-dir"])),
);
const stageCheckout = path.join(path.dirname(mainCheckout), "paseo-stage");

const commands = { run, list, install, uninstall };
const command = commands[positionals[0] ?? "run"];
if (!command) {
  process.stderr.write("usage: fork-stage.mjs [run [--now] | list | install | uninstall]\n");
  process.exit(2);
}
await command();

/** The ready PRs that main does not have yet, and the key of a build of them. Null when none. */
function wanted() {
  const listed = readyPrs(readFileSync(handoff, "utf8"));
  if (listed.length === 0) return null;
  const open = openPrs({ repo: REPO, cwd: mainCheckout });
  const base = git(mainCheckout, ["ls-remote", "origin", "refs/heads/main"]).split("\t")[0];
  const inMain = (sha) =>
    spawnSync("git", ["merge-base", "--is-ancestor", sha, base], { cwd: mainCheckout }).status ===
    0;
  const prs = listed.filter((pr) => open.has(pr) && !inMain(open.get(pr).headRefOid));
  return prs.length === 0 ? null : { prs, key: stageKey({ base, prs, open }) };
}

function list() {
  git(mainCheckout, ["fetch", "--quiet", "origin"]);
  const next = wanted();
  process.stdout.write(`${next ? next.prs.map((pr) => `--pr ${pr}`).join(" ") : ""}\n`);
}

async function run() {
  const next = wanted();
  if (next === null) return;
  const last = readJson(STAGE_TRY_FILE);
  if (last?.key !== next.key && !args.now) {
    // Two PRs often become ready within a minute of each other, so a new list waits for one look.
    writeJson(STAGE_TRY_FILE, { key: next.key, tried: false });
    return;
  }
  if (last?.key === next.key && last.tried) return;
  const busy = busyReason();
  if (busy) return log(`not now: ${busy}`);

  const stale = readJson(STAGE_FILE);
  if (stale) discardStage(stale);
  prepareCheckout();
  log(`building ${next.prs.map((pr) => `#${pr}`).join(", ")} ahead in ${stageCheckout}`);
  writeJson(STAGE_TRY_FILE, { key: next.key, tried: true, pid: process.pid });
  const child = spawn(
    "node",
    ["scripts/fork-build.mjs", "--stage", ...next.prs.flatMap((pr) => ["--pr", String(pr)])],
    { cwd: stageCheckout, stdio: ["ignore", 1, 2] },
  );
  const ended = new Promise((resolve) => {
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      child.kill("SIGTERM");
      process.exit(1);
    });
  }
  for (;;) {
    const code = await Promise.race([ended, sleep(60_000, null, { ref: false })]);
    if (code !== null) {
      log(code === 0 ? "ready" : `nothing kept (exit ${code})`);
      if (code === RETRY_STAGE) writeJson(STAGE_TRY_FILE, { key: next.key, tried: false });
      process.exitCode = 0;
      return;
    }
    let now;
    try {
      now = wanted();
    } catch (error) {
      log(`could not look again: ${error.message}`);
      continue;
    }
    if (now?.key !== next.key) {
      log("the ready PRs changed; stopping, the next look starts over");
      child.kill("SIGTERM");
      await ended;
      return;
    }
  }
}

function busyReason() {
  const builds = spawnSync(
    "systemctl",
    ["--user", "list-units", "paseo-fork-build-*", "--state=active,activating", "--no-legend"],
    { encoding: "utf8" },
  ).stdout.trim();
  if (builds) return "a fork build is running";
  const available = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync("/proc/meminfo", "utf8"));
  const memory = Number(available[1]) / 1024 ** 2;
  if (memory < MIN_MEMORY_GB) return `${memory.toFixed(1)} GB of memory free`;
  const disk = freeGb();
  return disk < MIN_DISK_GB ? `${disk.toFixed(1)} GB of disk free` : null;
}

/** Makes ../paseo-stage once, then puts it on origin/main, so its scripts are main's. */
function prepareCheckout() {
  git(mainCheckout, ["fetch", "--quiet", "origin"]);
  if (!existsSync(stageCheckout)) {
    git(mainCheckout, ["worktree", "add", "--quiet", "--detach", stageCheckout, "origin/main"]);
    spawnSync("mise", ["trust", "--quiet", stageCheckout]);
  }
  git(stageCheckout, ["checkout", "--quiet", "--force", "--detach", "origin/main"]);
  // Links, so the push credentials stay in one place. The folder itself is real: git ignores
  // `.secrets/`, which a link to a folder does not match, and an untracked file means a full build.
  const from = path.join(mainCheckout, "packages/app/.secrets");
  const to = path.join(stageCheckout, "packages/app/.secrets");
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (!existsSync(path.join(to, name))) {
      symlinkSync(path.join(from, name), path.join(to, name));
    }
  }
}

function units() {
  const dir = path.join(os.homedir(), ".config/systemd/user");
  return { service: path.join(dir, STAGE_UNIT), timer: path.join(dir, "paseo-fork-stage.timer") };
}

function install() {
  const { service, timer } = units();
  const mark = `# Written by scripts/fork-stage.mjs ("uninstall" removes it).`;
  mkdirSync(path.dirname(service), { recursive: true });
  // Behind everything else on the machine, and the first to go when memory runs out.
  writeFileSync(
    service,
    `${mark}
[Unit]
Description=Paseo fork: build the ready PRs ahead

[Service]
Type=oneshot
TimeoutStartSec=2h
CPUWeight=20
IOWeight=20
MemoryMax=18G
OOMScoreAdjust=900
Environment=SHELL=/bin/bash
WorkingDirectory=${mainCheckout}
ExecStart=/bin/bash -lc 'exec mise exec -- node scripts/fork-stage.mjs'
StandardOutput=append:%h/.paseo-fork-build/stage.log
StandardError=append:%h/.paseo-fork-build/stage.log
`,
  );
  writeFileSync(
    timer,
    `${mark}
[Unit]
Description=Paseo fork: look for ready PRs

[Timer]
OnActiveSec=1min
OnUnitInactiveSec=30s
AccuracySec=1s

[Install]
WantedBy=timers.target
`,
  );
  mkdirSync(path.dirname(STAGE_FILE), { recursive: true });
  spawnSync("systemctl", ["--user", "daemon-reload"]);
  const enabled = spawnSync("systemctl", ["--user", "enable", "--now", path.basename(timer)], {
    encoding: "utf8",
  });
  if (enabled.status !== 0) throw new Error(`enable failed: ${enabled.stderr}`);
  log(`installed for ${mainCheckout}`);
}

function uninstall() {
  const { service, timer } = units();
  spawnSync("systemctl", ["--user", "disable", "--now", path.basename(timer)]);
  spawnSync("systemctl", ["--user", "stop", STAGE_UNIT]);
  rmSync(service, { force: true });
  rmSync(timer, { force: true });
  spawnSync("systemctl", ["--user", "daemon-reload"]);
  log("removed");
}
