// Fork-only (Khang5687/paseo); never upstreamed.
// Helpers shared by the fork build scripts (fork-prepare, fork-android-apk, fork-build,
// fork-sync): input hashes for skip-when-unchanged stamps, free disk space, a per-checkout lock,
// and step timing.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { featureVerdicts } from "./fork-lib.mjs";

// Below this, no build starts (CLAUDE.md "Build it" step 1).
export const MIN_FREE_GB = 8;
// The APK's JS bundle step is the disk peak: on 2026-11-01 an incremental APK build took the disk
// from about 9.7 GB to 122 MB free. The Android build dir is about 1.5 GB and the owner's APK
// builds finished with 11 GB free, so 6 GB keeps about 4.5 GB above the build dir.
export const ANDROID_MIN_FREE_GB = 6;

export function freeGb(dir = "/") {
  const stats = statfsSync(dir);
  return (stats.bavail * stats.bsize) / 1024 ** 3;
}

export function gitRoot(cwd = process.cwd()) {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${cwd} is not inside a git checkout.`);
  return result.stdout.trim();
}

/**
 * Why a build must not start in `root`, or null when it may: builds merge, check and push from
 * the main checkout, so it has to be on main with a clean tree. An edit made there while a build
 * runs (an agent working in the wrong checkout) crashes the check halfway.
 */
export function checkoutProblem(root) {
  const git = (args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
  const branch = git(["branch", "--show-current"]);
  if (branch !== "main") {
    return `${root} is on ${branch || "a detached HEAD"}, not main. Builds run on main in the main checkout.`;
  }
  const changes = git(["status", "--porcelain"]).split("\n").filter(Boolean);
  if (changes.length === 0) return null;
  const shown = changes.slice(0, 5).join("; ");
  return (
    `${root} has ${changes.length} uncommitted change(s): ${shown}${changes.length > 5 ? "; ..." : ""}. ` +
    "Someone is editing the main checkout. Builds merge and check there, so an edit mid-build breaks them. " +
    "Commit or discard the change (agents work in their own worktree), then rerun."
  );
}

/**
 * sha256 over `extra` strings and the content of every file under `paths` that git sees in the
 * working tree: tracked (including uncommitted edits) and untracked, minus ignored files, so build
 * outputs such as dist/ never feed their own stamp.
 */
export function hashInputs(root, paths, extra = []) {
  const hash = createHash("sha256");
  for (const value of extra) hash.update(`${value}\0`);
  const listed = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths],
    { cwd: root, maxBuffer: 64 * 1024 * 1024 },
  );
  if (listed.status !== 0) throw new Error(`git ls-files failed:\n${listed.stderr}`);
  const files = [...new Set(listed.stdout.toString("utf8").split("\0").filter(Boolean))].sort();
  for (const file of files) {
    hash.update(`${file}\0`);
    try {
      hash.update(readFileSync(path.join(root, file)));
    } catch (error) {
      // Tracked but deleted in the working tree.
      if (error.code !== "ENOENT") throw error;
      hash.update("\0deleted");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** What decides a checkout's node_modules, besides Node and npm. */
export const INSTALL_INPUTS = ["package-lock.json", "patches", "scripts/postinstall-patches.mjs"];
/** The packages others use built, and where each build goes. */
export const BUILT_PACKAGES = {
  highlight: "dist",
  protocol: "dist",
  client: "dist",
  relay: "dist",
  plugin: "dist",
  server: "dist",
  cli: "dist",
  "expo-two-way-audio": "build",
};
/** What decides those builds, besides the install. */
export const PACKAGE_INPUTS = [
  "package.json",
  "tsconfig.base.json",
  "tsconfig.json",
  "scripts/clean-package-dist.mjs",
  ...Object.keys(BUILT_PACKAGES).map((name) => `packages/${name}`),
];

/** Removes the built files that the build which started at `time` did not write. */
export function removeBuildsBefore(root, time) {
  for (const [name, out] of Object.entries(BUILT_PACKAGES)) {
    const dir = path.join(root, "packages", name, out);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (entry.isFile() && statSync(file).mtimeMs < time) rmSync(file);
    }
  }
}

export function readStamp(file) {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `pid` and every process it started, directly or not. */
function processTree(pid) {
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const rows = stdout.split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [pid];
  for (const parent of tree) {
    for (const [child, startedBy] of rows) if (startedBy === parent) tree.push(child);
  }
  return tree;
}

function signalAll(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // It has ended.
    }
  }
}

/**
 * Runs a command and returns its exit code. When this script is told to stop, or the process
 * `owner` is gone, everything the command started stops too and the script exits: `npm ci` goes on
 * without the process that started it, and `heavy` runs a job where no signal to its caller arrives.
 */
export async function runForOwner(command, args, { owner, ...options }) {
  if (owner && !isAlive(owner)) process.exit(1);
  const child = spawn(command, args, options);
  const stop = () => {
    const tree = processTree(child.pid);
    signalAll(tree, "SIGTERM");
    sleep(1000);
    signalAll(tree, "SIGKILL");
    process.exit(1);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, stop);
  const watch = setInterval(() => owner && !isAlive(owner) && stop(), 1000);
  try {
    return await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 1));
    });
  } finally {
    clearInterval(watch);
    for (const signal of signals) process.off(signal, stop);
  }
}

/** Whether `pid`, or something it started, runs `heavy`. */
function usesHeavy(pid) {
  const pids = processTree(pid).join();
  const { stdout } = spawnSync("ps", ["-o", "args=", "-p", pids], { encoding: "utf8" });
  return /^(?:\S*sh )?(?:\S*\/)?heavy /m.test(stdout);
}

/**
 * Takes `lockPath`, waiting while a live process holds it. Returns the release function.
 *
 * Inside a `heavy` job it gives up when the holder waits in the `heavy` line: that one would get its
 * turn only after this job, and this job would end only after that one. On 24 Dec 2026 a `spare` in a
 * heavy job kept everybody's jobs waiting for 44 minutes that way.
 */
export function acquireLock(lockPath, log, { everyMs = 2000 } = {}) {
  let announced = false;
  let nextLook = process.env.HEAVY_HELD === "1" ? 0 : Infinity;
  for (;;) {
    try {
      writeFileSync(lockPath, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const holder = Number(readStamp(lockPath));
    if (!holder || !isAlive(holder)) {
      // The holder exited without releasing it.
      try {
        unlinkSync(lockPath);
      } catch {}
      continue;
    }
    if (Date.now() >= nextLook) {
      // There is one turn and this job has it, so a holder with a `heavy` of its own waits.
      if (usesHeavy(holder)) {
        throw new Error(
          `pid ${holder} holds ${lockPath} and waits for the \`heavy\` turn that this job has. ` +
            "Run this outside `heavy`; it takes a turn itself when it needs one.",
        );
      }
      nextLook = Date.now() + 2000;
    }
    if (!announced) log(`waiting for pid ${holder} (${lockPath})`);
    announced = true;
    sleep(everyMs);
  }
  const release = () => {
    try {
      if (readStamp(lockPath) === String(process.pid)) unlinkSync(lockPath);
    } catch {}
  };
  process.on("exit", release);
  return release;
}

export function formatSeconds(seconds) {
  const s = Math.round(seconds);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Times named steps, logs each one as it ends, and prints them all as a table at the end. */
export function createTimer(log) {
  const started = Date.now();
  const rows = [];
  const record = (name, seconds, note = "") => {
    rows.push({ name, seconds, note });
    log(`${name}: ${note ? `${note}, ` : ""}${formatSeconds(seconds)}`);
  };
  return {
    record,
    run(name, fn) {
      const t = Date.now();
      const end = () => record(name, (Date.now() - t) / 1000);
      let result;
      try {
        result = fn();
      } finally {
        if (!(result instanceof Promise)) end();
      }
      return result instanceof Promise ? result.finally(end) : result;
    },
    table() {
      const width = Math.max(5, ...rows.map((row) => row.name.length));
      const line = (name, seconds, note) =>
        `| ${name.padEnd(width)} | ${formatSeconds(seconds).padStart(7)} | ${note} |`;
      return [
        `| ${"step".padEnd(width)} | ${"time".padStart(7)} | note |`,
        `| ${"-".repeat(width)} | ${"-".repeat(7)} | ---- |`,
        ...rows.map((row) => line(row.name, row.seconds, row.note)),
        line("total", (Date.now() - started) / 1000, "wall clock"),
      ].join("\n");
    },
  };
}

/**
 * How the builds after a green check share the disk. Remote daemon builds run on their hosts and
 * always start. The desktop build needs MIN_FREE_GB. The APK runs beside it only when the disk
 * holds MIN_FREE_GB + ANDROID_MIN_FREE_GB (14 GB); with room for the APK alone it waits for the
 * desktop build (and re-checks ANDROID_MIN_FREE_GB itself then); with less it does not run.
 */
export function planBuilds({ freeGb: free, android }) {
  if (free < MIN_FREE_GB) {
    return {
      stop: `${free.toFixed(1)} GB free, below ${MIN_FREE_GB} GB; free disk space and rerun.`,
    };
  }
  if (!android) return { android: "skip" };
  if (free >= MIN_FREE_GB + ANDROID_MIN_FREE_GB) return { android: "parallel" };
  return { android: free >= ANDROID_MIN_FREE_GB ? "after-desktop" : "no-disk" };
}

/**
 * The paseo CLI the fork scripts use to start and message agents: $PASEO_CLI, else the build the
 * host's daemon runs (~/paseo-fork/current, see fork-remote-daemon.sh), else `paseo` on PATH.
 * Timer and systemd units have a clean environment, so PATH alone is not enough there.
 */
export function paseoCli() {
  if (process.env.PASEO_CLI) return process.env.PASEO_CLI;
  const fork = path.join(os.homedir(), "paseo-fork/current/packages/cli/bin/paseo");
  return existsSync(fork) ? fork : "paseo";
}

/**
 * The message fork-build-bg.mjs sends the agent that asked for a build, built from the result
 * file fork-build wrote (`result` is null when it crashed before writing one). `notifyId` and
 * `prs` rebuild the rerun command. A green build says so in one line; anything else names the PRs
 * and the next step, so the woken agent does not have to work it out from the summary.
 */
export function buildMessage({ result, exitCode, summary, notifyId, prs, logDir }) {
  const rerun = (list) =>
    `node scripts/fork-build-bg.mjs --notify ${notifyId} ${list.map((pr) => `--pr ${pr}`).join(" ")}`.trim();
  const skipped = result?.skipped ?? [];
  const skippedPrs = skipped.map((line) => /^#(\d+)/.exec(line)?.[1]).filter(Boolean);
  const code = result?.code ?? exitCode;
  const next =
    'Next: CLAUDE.md "Build it" step 3 onward (remote daemons, handoff file, report to the owner).';
  const lines = [];
  if (result === null) {
    lines.push(
      `Fork build CRASHED (exit ${exitCode}) before it wrote a result. Read the log in ${logDir}, fix the cause, and rerun: ${rerun(prs)}`,
    );
  } else if (result.dryRun) {
    lines.push(
      `Fork build DRY RUN finished (exit ${code}): nothing was merged, pushed or built. The summary below says what a real run would do.`,
    );
  } else if (code === 0 && skipped.length === 0) {
    lines.push("Fork build finished: green. Every PR merged and every build passed.", next);
  } else if (code === 0) {
    lines.push(
      `Fork build finished and pushed main, but ${skipped.length} PR(s) were skipped: ${skippedPrs.map((pr) => `#${pr}`).join(", ")} (a conflict, a draft or a closed PR; the lines below say which).`,
      "Fix a conflict on that PR's own branch, never on main: in its worktree run `git fetch origin && git merge origin/main`, resolve, push the branch. Then rerun only the skipped PRs:",
      rerun(skippedPrs),
      next,
    );
  } else if (code === 4) {
    lines.push(
      "Fork build did not start its builds: not enough free disk. Tell the owner to free space (agents do not delete the owner's files), then rerun:",
      rerun(prs),
    );
  } else {
    lines.push(
      `Fork build FAILED (exit ${code}).${skipped.length > 0 ? ` Skipped PRs: ${skippedPrs.map((pr) => `#${pr}`).join(", ")}.` : ""}`,
      "If the summary says the check failed: nothing was pushed and local main still has the merges. Find the PR that broke it in the report, run `git reset --hard origin/main` in the main checkout, set that PR's handoff entry to blocked, and rerun without it. If it says another fork-sync is running or the push was refused, wait and rerun. Rerun command (drop the blocked PRs):",
      rerun(prs),
    );
  }
  lines.push("", "---", summary.trim(), "", `Logs: ${logDir}`);
  return lines.join("\n");
}

/**
 * What the nightly sync does with fork-sync's exit code (see its header): 0 and 3 need nobody,
 * 1 (checks failed) and 2 (conflicts) tell the Paseo manager, anything else is a crash.
 */
export function syncOutcome(code) {
  if (code === 0) return { kind: "done", note: "main is level with upstream or merged cleanly" };
  if (code === 3) {
    return {
      kind: "skip",
      note: "another fork-sync is running, or the sync worktree holds sync work in progress",
    };
  }
  if (code === 1) return { kind: "notify", note: "the checks failed on the merged tree" };
  if (code === 2) return { kind: "notify", note: "the merge conflicts" };
  return { kind: "crash", note: `fork-sync exited ${code}` };
}

/**
 * The Paseo manager's id from `paseo ls -g --label topic=paseo-manager --json`, or null. A manager
 * the daemon has not loaded since it went idle lists as "closed", and `paseo send` still reaches it
 * (the daemon loads a stored agent before it delivers), so only an archived agent is passed over.
 */
export function pickManager(agents) {
  return agents.find((agent) => !agent.archivedAt)?.id ?? null;
}

/** The systemd units of a fork build that runs now, one per line; "" when none does. */
export function activeForkBuild() {
  return spawnSync(
    "systemctl",
    ["--user", "list-units", "paseo-fork-build-*", "--state=active,activating", "--no-legend"],
    { encoding: "utf8" },
  ).stdout.trim();
}

/**
 * Whether a fork build is still before its push: one of the PRs it was started with is open. After
 * the push `main` stays put, and only its apps are being built.
 */
export function buildBeforePush(units, openPrs) {
  return [...units.matchAll(/--pr (\d+)/g)].some(([, pr]) => openPrs.has(Number(pr)));
}

// The newest merge that passed its check ahead (fork-check-ahead.mjs writes it).
export const CHECKED_SET = path.join(os.homedir(), ".paseo-fork-build/ahead/passed.json");

/**
 * The PRs a `--checked` build takes: `{ prs, runUrl, waiting }`, `waiting` the ready ones that are
 * not in it, or `{ problem }` when the last checked merge is not on today's `main`.
 */
export function checkedSet({ passed, base, handoff }) {
  if (!passed) return { problem: "no merge was checked ahead yet" };
  if (passed.base !== base) return { problem: "main moved since the last merge was checked ahead" };
  const ready = readyPrs(handoff);
  const gone = passed.prs.filter((pr) => !ready.includes(pr));
  if (gone.length > 0) {
    return { problem: `no longer ready: ${gone.map((pr) => `#${pr}`).join(", ")}` };
  }
  const waiting = ready.filter((pr) => !passed.prs.includes(pr));
  return { prs: passed.prs, runUrl: passed.runUrl, waiting };
}

/**
 * A message a fork script sends with `paseo send`. No sender comes with it, so the tag, first in the
 * text, is what keeps the daemon and agent-home's hooks from reading it as the owner's words.
 */
export function scriptMessage(text) {
  return `<system-agent-home kind="script">\n${text.trimEnd()}\n</system-agent-home>`;
}

/** Sends the Paseo manager one message, kept in `file` too. Returns whether it was sent. */
export function tellManager({ message, file, log, env }) {
  const cli = paseoCli();
  const listed = spawnSync(cli, ["ls", "-g", "--label", "topic=paseo-manager", "--json"], {
    env,
    encoding: "utf8",
  });
  if (listed.status !== 0) throw new Error(`paseo ls failed: ${listed.stderr}`);
  const manager = pickManager(JSON.parse(listed.stdout));
  writeFileSync(file, scriptMessage(message));
  if (!manager) {
    log(`no unarchived agent labelled topic=paseo-manager; the message is in ${file}`);
    return false;
  }
  const sent = spawnSync(cli, ["send", manager, "--prompt-file", file, "--no-wait"], {
    env,
    encoding: "utf8",
  });
  log(`send to ${manager}: exit ${sent.status}\n${sent.stdout}${sent.stderr}`);
  return sent.status === 0;
}

/**
 * The newest stable upstream release tag (`v<major>.<minor>.<patch>`, no `-nightly`/`-beta`/`-rc`
 * suffix) in `git ls-remote --tags upstream` output when it is newer than `mainVersion`, fork
 * main's root package.json version; else null. Upstream tags a release on its release branch,
 * not on main, so commit ancestry never says main has it; its reconcile PR brings the version to
 * main, so the version does.
 */
export function newUpstreamRelease({ lsRemote, mainVersion }) {
  // A prerelease main version (0.23.0-beta.1) is below its own stable tag.
  const parts = (version) => {
    const [core, pre] = version.replace(/^v/, "").split("-");
    return [...core.split(".").map(Number), pre ? 0 : 1];
  };
  const compare = (a, b) => {
    const [x, y] = [parts(a), parts(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || x[3] - y[3];
  };
  const tags = lsRemote
    .split("\n")
    .map((line) => /\srefs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/.exec(line.trim())?.[1])
    .filter(Boolean);
  const newest = tags.sort(compare).at(-1);
  return newest && compare(newest, mainVersion) > 0 ? newest : null;
}

/** Whether `now` falls on a Monday in Asia/Bangkok, the day of the Sunday-night 03:00 sync. */
function isBangkokMonday(now) {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Bangkok", weekday: "short" });
  return day.format(now) === "Mon";
}

/**
 * Whether a failed nightly sync (exit 1 or 2) messages the Paseo manager. Upstream is pulled in
 * once a week: only the Sunday-night run (03:00 Monday, Asia/Bangkok) or a stable upstream
 * release fork main lacks (`newRelease`, a tag or null) wakes the manager, since its resolver is
 * paid model work; other nights only log. `told` is the exit code the manager last heard about:
 * the same outcome is never sent twice. Returns `{ send, note, reason? }`; `reason` feeds
 * syncManagerMessage.
 */
export function syncNotifyDecision({ code, told, now, newRelease }) {
  if (told === String(code)) {
    return {
      send: false,
      note: "the Paseo manager already knows about this outcome; not sending again",
    };
  }
  if (newRelease)
    return {
      send: true,
      note: `upstream released ${newRelease}`,
      reason: { kind: "release", tag: newRelease },
    };
  if (isBangkokMonday(now))
    return { send: true, note: "the weekly sync", reason: { kind: "weekly" } };
  return { send: false, note: "clashes; waiting for the weekly sync on Sunday night" };
}

/**
 * The one message the nightly sync sends the Paseo manager. The timer never starts an agent
 * itself: a top-level agent per night became a new sidebar chat the owner never asked for, and
 * resolvers made product calls (which queue to keep) that are the owner's.
 */
export function syncManagerMessage({ code, why, reason, reportPath, checkout, worktree }) {
  const cause =
    reason.kind === "release"
      ? `Upstream released ${reason.tag}, so this comes before the weekly sync on Sunday night.`
      : "This is the weekly upstream sync (Sunday night).";
  return [
    `${cause} It did not finish green: ${why} (fork-sync exit ${code}).`,
    `Report: ${reportPath}`,
    "",
    code === 2
      ? `Conflicts: the run aborted its merge. To resolve, redo it with \`node scripts/fork-sync.mjs --apply\` from ${checkout} (it leaves the conflicts in ${worktree}), resolve, commit, then \`node scripts/fork-sync.mjs --apply --resume\`.`
      : `Checks failed: the merge is committed in ${worktree}. Fix what upstream broke as commits on top of it, then \`node scripts/fork-sync.mjs --apply --resume\` from ${checkout}.`,
    `Per CLAUDE.md "Syncing with upstream": resolve it now, yourself or with a subagent in your own workspace, and ask the owner when a conflict needs a product call. This message comes once until the outcome changes; other nights only log.`,
  ].join("\n");
}

/**
 * fork-sync-bg.mjs's arguments: `--notify <agent>` (required), `--worker <dir>` (internal, the
 * detached half), and everything else for fork-sync.mjs. Returns `{ error }` when unusable.
 */
export function parseSyncBgArgs(argv) {
  const rest = [...argv];
  const take = (name) => {
    const index = rest.indexOf(name);
    if (index === -1) return { value: undefined };
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) return { error: `${name} needs a value` };
    rest.splice(index, 2);
    return { value };
  };
  const worker = take("--worker");
  const notify = take("--notify");
  const error =
    worker.error ?? notify.error ?? (notify.value ? null : "--notify <agent-id> is required");
  if (error) return { error };
  return { notifyId: notify.value, workerDir: worker.value, syncArgs: rest };
}

/**
 * Why a background fork-sync must not start, or null when it may. `lockHolder` is the pid in
 * ~/.paseo-fork-sync/lock (fork-sync's own lock, also taken by the sync inside a fork build) and
 * `holderAlive` whether it still runs; `units` is systemctl's list of active sync units (a
 * background sync that has not taken the lock yet, or the nightly timer's service).
 */
export function syncBusyReason({ lockHolder, holderAlive, units }) {
  if (lockHolder && holderAlive) {
    return `another fork-sync is running (pid ${lockHolder}, lock ~/.paseo-fork-sync/lock).`;
  }
  if (units.trim()) return `another fork-sync is running:\n${units.trim()}`;
  return null;
}

/**
 * The one message fork-sync-bg.mjs sends the agent that started the sync: the exit code and what
 * it means, the next step, the report and the log. `syncArgs` tells a push run from a rehearsal.
 */
export function syncBgMessage({ code, syncArgs, reportPath, logPath, checkout, worktree }) {
  const applying = syncArgs.includes("--apply") || syncArgs.includes("--apply-if-green");
  const keepsConflicts = syncArgs.includes("--apply") && !syncArgs.includes("--apply-if-green");
  const command = `node scripts/fork-sync.mjs ${syncArgs.join(" ")}`.trim();
  const { note } = syncOutcome(code);
  const lines = [];
  if (code === 0) {
    lines.push(
      `Fork sync finished green (exit 0): ${note}.`,
      applying
        ? "Fork main on origin now has the merge (when there was one to push)."
        : "No push was asked for: fork main was not changed.",
    );
  } else if (code === 1) {
    lines.push(
      `Fork sync FAILED (exit 1): ${note}. Nothing was pushed.`,
      `The merge is committed in ${worktree}. Fix what upstream broke as commits on top of it, then run \`node scripts/fork-sync.mjs --apply --resume\` from ${checkout}.`,
    );
  } else if (code === 2) {
    lines.push(
      `Fork sync stopped (exit 2): ${note}. Nothing was pushed.`,
      keepsConflicts
        ? `The conflicts are left in ${worktree}: resolve them there, commit, then run \`node scripts/fork-sync.mjs --apply --resume\` from ${checkout}.`
        : `The merge was aborted. To resolve it, run \`node scripts/fork-sync.mjs --apply\` from ${checkout} (it leaves the conflicts in ${worktree}), resolve, commit, then \`--apply --resume\`.`,
    );
  } else if (code === 3) {
    lines.push(
      `Fork sync did not run (exit 3): ${note}. Nothing changed. The report says which and how to go on; then start it again: ${command}`,
    );
  } else {
    lines.push(
      `Fork sync CRASHED (exit ${code}). Read the log, fix the cause, and rerun: ${command}`,
    );
  }
  lines.push(`Command: ${command}`, `Report: ${reportPath}`, `Log: ${logPath}`);
  return lines.join("\n");
}

// The GitHub Actions workflow that runs the fork check split across machines (CLAUDE.md "Build it").
export const GITHUB_CHECK_WORKFLOW = "fork-check.yml";
// The GitHub Actions workflow that builds and publishes the iPhone app (docs/fork-updates.md).
export const IOS_IPA_WORKFLOW = "fork-ios-ipa.yml";

/**
 * Why a dispatch of `workflow` did not start a run, in words for the build summary. `stderr` is
 * what `gh workflow run` (or `git push`) printed; the HTTP status is in it. For the check, every
 * one of these makes fork-build run the local check instead.
 */
export function dispatchFailureReason(stderr, workflow = GITHUB_CHECK_WORKFLOW) {
  const text = stderr.trim();
  const firstLine = text.split("\n")[0] ?? "";
  if (/actions (has been|is|are) disabled|disabled for this repo/i.test(text)) {
    return "GitHub Actions is turned off for the repo";
  }
  if (/HTTP 404|workflow \S+ not found|could not find any workflows/i.test(text)) {
    return `${workflow} is not on origin main yet`;
  }
  if (
    /could not resolve host|connection (refused|reset)|timed? ?out|dial tcp|network is unreachable|unable to access|early eof/i.test(
      text,
    )
  ) {
    return `GitHub is unreachable (${firstLine})`;
  }
  return `gh could not start it (${firstLine || "no message"})`;
}

// Node, the browser and the agent CLIs on GitHub's machines move on without the repo changing, so
// an old pass says less and less. A week covers a build and the checks of its PRs before it.
const GREEN_TREE_DAYS = 7;

/**
 * What GitHub's own runs of the workflow file on `workflowRef` say about `tree` (a git tree id:
 * every file of the checkout): the run that `passed`, one still `going`, one that `failed`, each
 * null when there is none. A run whose title names a tree fails unless it had that very tree checked
 * out, so any changed file means a different id and no match. Nothing but such a run is proof.
 */
export function runsOfTree(runs, tree, now, workflowRef = "main") {
  const oldest = now - GREEN_TREE_DAYS * 24 * 60 * 60 * 1000;
  const mine = /^[0-9a-f]{40}$/.test(tree)
    ? runs.filter(
        (run) =>
          run.event === "workflow_dispatch" &&
          run.headBranch === workflowRef &&
          Date.parse(run.createdAt) >= oldest &&
          run.displayTitle.endsWith(` tree ${tree}`),
      )
    : [];
  const ended = (conclusion) =>
    mine.find((run) => run.status === "completed" && run.conclusion === conclusion) ?? null;
  return {
    passed: ended("success"),
    going: mine.find((run) => run.status !== "completed") ?? null,
    failed: ended("failure"),
  };
}

/**
 * GitHub runs 20 jobs at once for the whole account, which is one check. A build's own check (its
 * stamp is a time) goes first; `ahead-` and `yield-` checks can wait. Of the runs still going:
 * the build check, and the ones that make way for it. Any other run is somebody's own, left alone.
 * A `full-` run, every test of main once a week, makes way for each other check. A run of the workflow
 * with another title is a lab's: hours on one machine, so nobody waits for it.
 * `joined` is the id of the run a build waits for instead of starting its own.
 */
export function checksByTurn(runs, joined = null) {
  const going = runs.filter((run) => run.status !== "completed");
  const isFull = (run) => run.displayTitle.startsWith("Fork check full-");
  const isBuild = (run) =>
    run.databaseId === joined || /^Fork check \d{4}-\d\d-\d\dT/.test(run.displayTitle);
  return {
    build: going.find(isBuild) ?? null,
    canWait: going.filter((run) => /^Fork check (ahead|yield|full)-/.test(run.displayTitle)),
    full: going.filter(isFull),
    others: going.filter((run) => run.displayTitle.startsWith("Fork check ") && !isFull(run)),
  };
}

/**
 * What the next "build it" merges: the PRs whose handoff entry (`## Open` in ~/git/paseo-HANDOFF.md)
 * says `ready`, in merge order: by number, but a PR comes after the ones its entry names in
 * "stacked on: #N" or "merge after #N". A PR stacked on one that is open and not ready is left out.
 */
export function readyPrs(handoff) {
  const open = /^## Open\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(handoff)?.[1] ?? "";
  const entries = new Map();
  for (const entry of open.split(/^(?=### )/m)) {
    const pr = Number(/^### #(\d+) /.exec(entry)?.[1]);
    if (!pr) continue;
    const stacked = /^- stacked on: *#(\d+)/im.exec(entry)?.[1];
    entries.set(pr, {
      ready: /^- status: *ready *$/m.test(entry),
      stacked: stacked ? Number(stacked) : null,
      after: [...entry.matchAll(/merge after #(\d+)/gi)].map((match) => Number(match[1])),
    });
  }
  const order = [];
  const visit = (pr, seen) => {
    const entry = entries.get(pr);
    if (!entry) return true; // Merged already, or never listed.
    if (!entry.ready || seen.includes(pr)) return false;
    if (order.includes(pr)) return true;
    const above = [...seen, pr];
    for (const other of entry.after) visit(other, above);
    if (entry.stacked !== null && !visit(entry.stacked, above)) return false;
    order.push(pr);
    return true;
  };
  for (const pr of [...entries.keys()].toSorted((a, b) => a - b)) visit(pr, []);
  return order;
}

// GitHub takes 65,535 characters of dispatch inputs in all.
const MAX_TIMES_CHARS = 60_000;

/** `{ file: seconds }` as the workflow input: the longest files first, as many as fit. */
export function timesInput(seconds) {
  const kept = [];
  let length = 2;
  for (const [file, spent] of Object.entries(seconds).sort((a, b) => b[1] - a[1])) {
    length += JSON.stringify(file).length + String(spent).length + 2;
    if (length > MAX_TIMES_CHARS) break;
    kept.push([file, spent]);
  }
  return JSON.stringify(Object.fromEntries(kept));
}

/** Folds every job's `fork-check --results` JSON into one per-file pass map plus the step lists. */
function mergeCheckResults(results) {
  const files = new Map();
  const staticFailures = [];
  const listErrors = [];
  const flaky = [];
  for (const result of results) {
    for (const [file, passed] of Object.entries(result.files ?? {})) {
      files.set(file, (files.get(file) ?? true) && passed);
    }
    for (const step of result.static ?? []) if (!step.ok) staticFailures.push(step.name);
    listErrors.push(...(result.listErrors ?? []));
    flaky.push(...(result.flaky ?? []));
  }
  return { files, staticFailures, listErrors, flaky };
}

/**
 * Reads a finished GitHub check run. `jobs` is `[{ name, conclusion, url }]` from `gh run view`;
 * `results` is every job's `fork-check --results` JSON that could be downloaded. Passes only when
 * every job succeeded. Failed spec and unit files are mapped back to fork PRs through `features`,
 * in the report shape fork-check prints, so the summary reads the same as a local check. `full` is a
 * run of every unit test, which starts no spec.
 */
export function githubCheckOutcome({ runUrl, head, jobs, results, features, full = false }) {
  const { files, staticFailures, listErrors, flaky } = mergeCheckResults(results);
  const verdicts = featureVerdicts(features, files);
  // The jobs split the files between them; one that is in no job's result was lost on the way.
  const lost = [
    ...new Set(
      features
        .filter((feature) => feature.retired === undefined)
        .flatMap((feature) => feature.tests.concat(feature.e2e ?? [])),
    ),
  ].filter((file) => !files.has(file));
  const failing = verdicts.filter((verdict) => verdict.status === "fail");
  const mapped = new Set(failing.flatMap((verdict) => verdict.failed));
  const unmapped = [...files].filter(([file, passed]) => !passed && !mapped.has(file));
  const failedJobs = jobs.filter((job) => job.conclusion !== "success");
  // A job can also fail because its machine broke; then no test has a word to say about the files.
  const failedTest =
    [...files.values()].includes(false) || listErrors.length > 0 || staticFailures.length > 0;
  const ok = jobs.length > 0 && failedJobs.length === 0 && !failedTest && lost.length === 0;
  const passing = verdicts.filter((verdict) => verdict.status === "pass").length;
  const lines = [
    `## Fork check: ${ok ? "PASS" : "FAIL"} (GitHub Actions)`,
    "",
    `Commit ${head}. ${passing} of ${verdicts.length} features pass (${full ? `all ${files.size} unit and browser test files` : "unit + e2e"}).`,
    "",
    `Run: ${runUrl}`,
    `- ${jobs
      .map((job) =>
        job.conclusion === "success"
          ? `${job.name} passed`
          : `${job.name} ${(job.conclusion ?? "unfinished").toUpperCase()}${job.failedStep ? ` at "${job.failedStep}"` : ""} (${job.url})`,
      )
      .join(", ")}`,
  ];
  if (staticFailures.length > 0) lines.push(`- ${staticFailures.join(", ")} FAILED`);
  for (const error of listErrors) lines.push(`- Feature list: ${error}`);
  for (const verdict of failing) {
    lines.push(`- FAIL #${verdict.pr} ${verdict.title}: ${verdict.failed.join(", ")}`);
  }
  if (unmapped.length > 0) {
    lines.push(`- Failed files no fork PR lists: ${unmapped.map(([file]) => file).join(", ")}`);
  }
  if (lost.length > 0) lines.push(`- Listed but in no job's results: ${lost.join(", ")}`);
  const untested = verdicts.filter((verdict) => verdict.status === "untested");
  if (untested.length > 0) {
    lines.push(`- No tests by design: ${untested.map((v) => `#${v.pr}`).join(" ")}`);
  }
  if (flaky.length > 0) lines.push(`- Flaky (failed, then passed on rerun): ${flaky.join("; ")}`);
  return { ok, failedTest, report: `${lines.join("\n")}\n` };
}
