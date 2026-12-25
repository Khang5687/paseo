#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Checks a checkout right after an agent edited it, so that the agent's own `npm run typecheck`, lint
// and commit find everything passed. .omp/extensions/after-edit.ts calls it after each edit.
//
//   node scripts/fork-after-edit.mjs   in the checkout; the extension does not wait for it
//
// One process on the whole machine runs the type check and the linter, at the lowest priority. An
// edit in the same checkout starts them again; what a big type check already did is kept. An edit in
// another checkout is left to the agent's own check. That check stops this one and goes on where it
// is. This one never starts a first check of a whole package.
//
// `touch ~/.paseo-fork-build/after-edit-off` turns it off.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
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

const HOME = path.join(os.homedir(), ".paseo-fork-build");
const OFF = path.join(HOME, "after-edit-off");
/** `<pid> <checkout>` of the process that checks. */
const LOCK = path.join(HOME, "after-edit.lock");
const LINTED = /\.(jsx?|tsx?)$/;
// Agents send several edits at once.
const QUIET_MS = 300;
// What `heavy`, the Omen's queue for big jobs, asks for. A type that everything uses takes 1.6 GB.
const FREE_KB = 6 * 1024 ** 2;

/** Its time is the time of the last edit. */
const editIn = (root) => path.join(root, ".dev/after-edit");
const editedAt = (root) => statSync(editIn(root)).mtimeMs;

/** The process that checks now and its checkout, or null. */
function running() {
  let holder;
  try {
    holder = /^(\d+) (.+)$/s.exec(readFileSync(LOCK, "utf8"));
  } catch {
    return null;
  }
  if (!holder) return null;
  const { stdout } = spawnSync("ps", ["-p", holder[1], "-o", "args="], { encoding: "utf8" });
  if (!stdout.includes("fork-after-edit.mjs")) return null;
  return { pid: Number(holder[1]), root: holder[2] };
}

/** `process.kill` for a process that may have ended by itself. */
function end(pid) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/** Ends the type check in `root` that nobody waits for. */
export function stopAfterEdit(root) {
  const worker = running();
  if (worker?.root === root) end(worker.pid);
}

/** False when another process has the lock. */
function takeLock(root) {
  const mine = `${LOCK}.${process.pid}`;
  // Linked, so that nobody reads a lock without its holder.
  writeFileSync(mine, `${process.pid} ${root}`);
  try {
    linkSync(mine, LOCK);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    unlinkSync(mine);
  }
  if (running()) return false;
  // Its process is gone.
  try {
    unlinkSync(LOCK);
  } catch {}
  return takeLock(root);
}

/** The memory a new process can get, in KB. */
function freeMemory() {
  try {
    const info = readFileSync(process.env.HEAVY_MEMINFO ?? "/proc/meminfo", "utf8");
    return Number(/^MemAvailable:\s+(\d+) kB$/m.exec(info)[1]);
  } catch {
    return os.freemem() / 1024;
  }
}

/** The folder with the limits of all agents together, or null on a machine without them. */
function agentsGroup() {
  if (process.env.AGENT_ROOM_CG) return process.env.AGENT_ROOM_CG;
  const args = ["--user", "show", "-p", "ControlGroup", "--value", "agent.slice"];
  const slice = spawnSync("systemctl", args, { encoding: "utf8" }).stdout?.trim();
  return slice ? path.join("/sys/fs/cgroup", slice) : null;
}

/** What all agents together may still take before they are slowed down, in KB. */
function agentsRoom(group) {
  try {
    const read = (name) => readFileSync(path.join(group, name), "utf8").trim();
    const high = read("memory.high");
    const limit = high === "max" ? read("memory.max") : high;
    return limit === "max" ? Infinity : (Number(limit) - Number(read("memory.current"))) / 1024;
  } catch {
    return Infinity;
  }
}

/**
 * Whether the Omen's memory guard has paused the big jobs. It does that for a hot disk too, when
 * memory looks fine, and its pause does not reach a check, which runs beside the chat.
 */
function isPaused(group) {
  try {
    const freeze = readFileSync(path.join(group, "agent-heavy.slice/cgroup.freeze"), "utf8");
    return freeze.trim() === "1";
  } catch {
    return false;
  }
}

function hasRoom() {
  if (freeMemory() < FREE_KB) return false;
  const group = agentsGroup();
  return group === null || (agentsRoom(group) >= FREE_KB && !isPaused(group));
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
    if (!job.isDone) end(-child.pid);
  };
  return job;
}

async function checkUntilQuiet(root) {
  const unwanted = new AbortController();
  let typecheck;
  process.on("SIGTERM", () => {
    unwanted.abort();
    typecheck?.stop();
  });
  const isQuiet = () => Date.now() - editedAt(root) >= QUIET_MS;
  for (let checked = 0; checked !== editedAt(root); ) {
    if (!takeLock(root)) return;
    try {
      while (!unwanted.signal.aborted && !isQuiet()) await sleep(50);
      if (unwanted.signal.aborted || !hasRoom()) return;
      checked = editedAt(root);
      const files = changedFiles(root);
      typecheck = start(root, "fork-typecheck.mjs", ["--light"]);
      const jobs = [typecheck];
      if (files.length > 0) jobs.push(start(root, "fork-lint.mjs", files));
      const ended = Promise.all(jobs.map((job) => job.ended));
      while (jobs.some((job) => !job.isDone) && checked === editedAt(root)) {
        await Promise.race([ended, sleep(100)]);
      }
      for (const job of jobs) job.stop();
      await ended;
    } finally {
      unlinkSync(LOCK);
    }
  }
}

async function main() {
  const root = process.cwd();
  if (existsSync(OFF) || !existsSync(path.join(root, "node_modules"))) return;
  mkdirSync(HOME, { recursive: true });
  mkdirSync(path.join(root, ".dev"), { recursive: true });
  const now = new Date();
  if (existsSync(editIn(root))) utimesSync(editIn(root), now, now);
  else writeFileSync(editIn(root), "");

  os.setPriority(os.constants.priority.PRIORITY_LOW);
  await checkUntilQuiet(root);
}

if (isMainModule(import.meta.url)) await main();
