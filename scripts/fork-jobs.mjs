// Fork-only (Khang5687/paseo); never upstreamed.
// Runs the commands of a fork build side by side, each with its own log: for fork-build.mjs and for
// the build made ahead (fork-stage-lib.mjs).
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, symlinkSync } from "node:fs";
import path from "node:path";
import { formatSeconds } from "./fork-build-lib.mjs";
import { REPO } from "./fork-release-lib.mjs";

/**
 * `build(name, command, args, { env, notes })` starts one and resolves to `{ name, ok, code,
 * logPath }`, never rejects; `notes` names exit codes that are answers. `stop()` ends all of them,
 * with everything they started, and starts no more. They also end with this process.
 */
export function createJobs({ root, logDir, timer, log }) {
  const children = new Set();
  let firstStart = null;
  let stopped = false;

  function build(name, command, commandArgs, { env = {}, notes = {} } = {}) {
    const logPath = path.join(logDir, `${name.replaceAll(" ", "-")}.log`);
    if (stopped) return Promise.resolve({ name, ok: false, code: null, logPath });
    const out = openSync(logPath, "w");
    const started = Date.now();
    firstStart ??= started;
    log(`${name}: started (log ${logPath})`);
    return new Promise((resolve) => {
      // A process group of its own, so stopping it reaches everything it started.
      const child = spawn(command, commandArgs, {
        cwd: root,
        env: { ...process.env, ...env },
        stdio: ["ignore", out, out],
        detached: true,
      });
      children.add(child);
      const end = (code) => {
        if (!children.delete(child)) return;
        closeSync(out);
        const failure = stopped ? "stopped" : `FAILED (exit ${code})`;
        const note = code === 0 ? "ok" : (notes[code] ?? failure);
        const at = formatSeconds((started - firstStart) / 1000);
        timer.record(name, (Date.now() - started) / 1000, `${note}, started at +${at}`);
        resolve({ name, ok: code === 0, code, logPath });
      };
      child.on("error", (error) => {
        log(`${name}: ${error.message}`);
        end(127);
      });
      child.on("close", end);
    });
  }

  function stop() {
    stopped = true;
    for (const child of children) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // It ended on its own.
      }
    }
  }
  process.on("exit", stop);

  return { build, stop, isStopped: () => stopped };
}

/**
 * Sends each app to its GitHub release as soon as it is built, while other things still run:
 * uploading takes a minute, and no feed names the file until the publish step. `add` takes the
 * promise of the job that makes `file`; `sent` lists the ones GitHub has, `all` every one started.
 */
export function createUploads({ jobs, logDir }) {
  const uploads = new Map();
  function add(job, tag, name, file) {
    const done = job.then(async ({ ok }) => {
      if (!ok || jobs.isStopped()) return false;
      // gh names an asset after its file, so the app gets its public name through a symlink.
      const link = path.join(logDir, "upload", name);
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(file, link);
      const sendArgs = ["release", "upload", tag, link, "--repo", REPO, "--clobber"];
      return (await jobs.build(`upload to ${tag}`, "gh", sendArgs)).ok;
    });
    uploads.set(name, { tag, done });
  }
  return {
    add,
    all: () => [...uploads].map(([name, { tag }]) => ({ tag, name })),
    isSent: (name) => uploads.get(name)?.done ?? Promise.resolve(false),
    async sent() {
      const list = [];
      for (const [name, { tag, done }] of uploads) if (await done) list.push({ tag, name });
      return list;
    },
  };
}
