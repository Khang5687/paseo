#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Checks a checkout right after an agent edited it, so that the agent's own `npm run typecheck`, lint
// and commit find everything passed. .omp/extensions/after-edit.ts calls it after each edit.
//
//   node scripts/fork-after-edit.mjs   in the checkout; the extension does not wait for it
//
// One process per checkout runs the type check and the linter at the lowest priority. An edit while
// they run starts them again; what a big type check already did is kept. The agent's own type check
// stops this one and goes on where it is. It never starts a first check of a whole package.
//
// `touch ~/.paseo-fork-build/after-edit-off` turns it off.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isMainModule } from "./is-main-module.mjs";

const OFF = path.join(os.homedir(), ".paseo-fork-build/after-edit-off");
const LINTED = /\.(jsx?|tsx?)$/;
// Agents send several edits at once.
const QUIET_MS = 300;
// A type that everything uses takes 1.6 GB.
const FREE_GB = 4;

const lockIn = (root) => path.join(root, ".dev/after-edit.lock");
/** Its time is the time of the last edit. */
const editIn = (root) => path.join(root, ".dev/after-edit");

/** The process that checks `root` now, or 0. */
function runningIn(root) {
  try {
    const pid = Number(readFileSync(lockIn(root), "utf8"));
    const { stdout } = spawnSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" });
    return stdout.includes("fork-after-edit") ? pid : 0;
  } catch {
    return 0;
  }
}

/** Ends the type check in `root` that nobody waits for. */
export function stopAfterEdit(root) {
  const pid = existsSync(lockIn(root)) ? runningIn(root) : 0;
  if (pid > 0) process.kill(pid, "SIGTERM");
}

/** False when another process has the lock. */
function takeLock(root) {
  const lock = lockIn(root);
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    if (runningIn(root)) return false;
    // Its process is gone. If two find that out at once, one of them gets the next one.
    unlinkSync(lock);
    return takeLock(root);
  }
}

/** The files a commit would lint. */
function changedFiles(root) {
  const list = (...args) =>
    spawnSync("git", [...args, "-z"], { cwd: root, encoding: "utf8" }).stdout.split("\0");
  return [
    ...list("diff", "HEAD", "--name-only", "--diff-filter=d"),
    ...list("ls-files", "--others", "--exclude-standard"),
  ].filter((file) => LINTED.test(file));
}

/** A script of the checkout, or this one's when its branch has none. In a group of its own. */
function start(root, script, args) {
  const own = path.join(root, "scripts", script);
  const child = spawn(
    process.execPath,
    [existsSync(own) ? own : path.join(import.meta.dirname, script), ...args],
    {
      cwd: root,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, PASEO_AFTER_EDIT: "1" },
    },
  );
  const job = { isDone: false };
  job.ended = new Promise((resolve) => child.on("close", resolve)).then(() => (job.isDone = true));
  job.stop = () => {
    if (!job.isDone) process.kill(-child.pid, "SIGTERM");
  };
  return job;
}

async function checkUntilQuiet(root) {
  const editedAt = () => statSync(editIn(root)).mtimeMs;
  const unwanted = new AbortController();
  let typecheck;
  let checked = 0;
  process.on("SIGTERM", () => {
    unwanted.abort();
    typecheck?.stop();
  });
  while (checked !== editedAt() && !unwanted.signal.aborted) {
    while (Date.now() - editedAt() < QUIET_MS) await sleep(50);
    checked = editedAt();
    const files = changedFiles(root);
    const lint = files.length > 0 ? start(root, "fork-lint.mjs", files) : null;
    typecheck = start(root, "fork-typecheck.mjs", ["--light"]);
    const jobs = lint ? [typecheck, lint] : [typecheck];
    const ended = Promise.all(jobs.map((job) => job.ended));
    while (jobs.some((job) => !job.isDone) && checked === editedAt()) {
      await Promise.race([ended, sleep(100)]);
    }
    typecheck.stop();
    if (!unwanted.signal.aborted) lint?.stop();
    await ended;
  }
  return checked;
}

async function main() {
  const root = process.cwd();
  if (existsSync(OFF) || !existsSync(path.join(root, "node_modules"))) return;
  mkdirSync(path.join(root, ".dev"), { recursive: true });
  const now = new Date();
  if (existsSync(editIn(root))) utimesSync(editIn(root), now, now);
  else writeFileSync(editIn(root), "");
  if (os.freemem() < FREE_GB * 1024 ** 3) return;

  os.setPriority(os.constants.priority.PRIORITY_LOW);
  for (let checked = 0; checked !== statSync(editIn(root)).mtimeMs; ) {
    if (!takeLock(root)) return;
    checked = await checkUntilQuiet(root);
    unlinkSync(lockIn(root));
  }
}

if (isMainModule(import.meta.url)) await main();
