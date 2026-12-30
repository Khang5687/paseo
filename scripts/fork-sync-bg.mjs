#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// A fork-sync without an agent babysitting it: starts scripts/fork-sync.mjs detached and returns
// at once; when the sync ends, one message with the exit code, what it means, the next step, the
// report and the log goes to the agent that asked. Same shape as fork-build-bg.mjs.
//
//   node scripts/fork-sync-bg.mjs --notify <agent-id> --apply --resume
//
// Every other argument (--apply, --apply-if-green, --resume, --no-check, --no-e2e, --upstream,
// --base, --worktree) goes to fork-sync.mjs. The sync runs as a transient systemd user service
// (paseo-fork-sync-bg-<time>), so it outlives the asking agent's turn. It is refused while
// another fork-sync runs (fork-sync's lock, the nightly timer's service, or another background
// sync), with the reason and exit 3. Logs and the message go to ~/.paseo-fork-sync/bg-<time>/;
// the report stays in ~/.paseo-fork-sync/last-report.md.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  gitRoot,
  paseoCli,
  parseSyncBgArgs,
  scriptMessage,
  syncBgMessage,
  syncBusyReason,
  syncOutcome,
} from "./fork-build-lib.mjs";

const USAGE =
  "usage: node scripts/fork-sync-bg.mjs --notify <agent-id> [fork-sync.mjs arguments]\n" +
  "  e.g. node scripts/fork-sync-bg.mjs --notify <agent-id> --apply --resume\n" +
  "Runs fork-sync detached and sends the agent one message when it ends (exit code, report, log).\n";
if (process.argv.includes("--help")) {
  process.stdout.write(USAGE);
  process.exit(0);
}
const parsed = parseSyncBgArgs(process.argv.slice(2));
if (parsed.error) {
  process.stderr.write(`${parsed.error}\n${USAGE}`);
  process.exit(2);
}
const { notifyId, workerDir, syncArgs } = parsed;
const root = gitRoot();
const syncDir = path.join(os.homedir(), ".paseo-fork-sync");

if (workerDir) process.exit(await runWorker());
launch();

function launch() {
  // Refuse here, before detaching, so the asking agent sees the reason at once.
  const busy = syncBusyReason({ ...lockState(), units: activeSyncUnits() });
  if (busy) {
    process.stderr.write(`Not starting the sync: ${busy}\n`);
    process.exit(3);
  }
  const stamp = new Date()
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "");
  const dir = path.join(syncDir, `bg-${stamp}`);
  mkdirSync(dir, { recursive: true });
  const unit = `paseo-fork-sync-bg-${stamp}`;
  // A clean environment (no SSH_* variables, which would attach test terminals to the owner's
  // tmux), and a login shell for mise's PATH, as in fork-build-bg.mjs.
  const forwarded = ["E2E_WORKERS"]
    .filter((name) => process.env[name])
    .map((name) => `--setenv=${name}=${process.env[name]}`);
  const started = spawnSync(
    "systemd-run",
    [
      "--user",
      "--quiet",
      "--collect",
      `--unit=${unit}`,
      `--working-directory=${root}`,
      "--setenv=SHELL=/bin/bash",
      ...forwarded,
      "--",
      "/bin/bash",
      "-lc",
      'exec "$@"',
      "bash",
      "mise",
      "exec",
      "--",
      "node",
      path.join(root, "scripts/fork-sync-bg.mjs"),
      "--worker",
      dir,
      "--notify",
      notifyId,
      ...syncArgs,
    ],
    { encoding: "utf8" },
  );
  if (started.status !== 0) {
    process.stderr.write(`systemd-run failed: ${started.stderr}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `Fork sync started as ${unit}.\n` +
      `One message goes to agent ${notifyId} when it ends. Do not wait on it; end your turn.\n` +
      `Progress: tail -f ${dir}/stderr.log   Stop: systemctl --user stop ${unit}\n`,
  );
}

/** fork-sync's own lock: the pid in ~/.paseo-fork-sync/lock and whether it still runs. */
function lockState() {
  const lockPath = path.join(syncDir, "lock");
  if (!existsSync(lockPath)) return { lockHolder: null, holderAlive: false };
  const lockHolder = Number(readFileSync(lockPath, "utf8")) || null;
  if (!lockHolder) return { lockHolder, holderAlive: false };
  try {
    process.kill(lockHolder, 0);
    return { lockHolder, holderAlive: true };
  } catch {
    return { lockHolder, holderAlive: false };
  }
}

/** Background syncs that may not have taken the lock yet, and the nightly timer's service. */
function activeSyncUnits() {
  return spawnSync(
    "systemctl",
    [
      "--user",
      "list-units",
      "paseo-fork-sync-bg-*",
      "paseo-fork-sync.service",
      "--state=active,activating",
      "--no-legend",
    ],
    { encoding: "utf8" },
  ).stdout;
}

async function runWorker() {
  const stdout = openSync(path.join(workerDir, "stdout.log"), "w");
  const stderrPath = path.join(workerDir, "stderr.log");
  const stderr = openSync(stderrPath, "w");
  // The asking agent's chat shows the sync as a job row with time left (docs/script-jobs.md).
  const jobId = scriptJob([
    "start",
    "--name",
    "Fork sync",
    "--agent",
    notifyId,
    "--log",
    stderrPath,
    "--pid",
    String(process.pid),
  ]);
  const code = await new Promise((resolve) => {
    const child = spawn("node", [path.join(root, "scripts/fork-sync.mjs"), ...syncArgs], {
      cwd: root,
      stdio: ["ignore", stdout, stderr],
    });
    child.on("error", () => resolve(127));
    child.on("close", (exit) => resolve(exit ?? 1));
  });
  closeSync(stdout);
  closeSync(stderr);
  if (jobId) {
    const status = code === 0 ? "ok" : "failed";
    scriptJob([
      "end",
      jobId,
      "--status",
      status,
      "--summary",
      `exit ${code}: ${syncOutcome(code).note}`,
    ]);
  }

  const checkout = path.dirname(
    path.resolve(
      root,
      spawnSync("git", ["rev-parse", "--git-common-dir"], {
        cwd: root,
        encoding: "utf8",
      }).stdout.trim(),
    ),
  );
  const worktreeIndex = syncArgs.indexOf("--worktree");
  const worktree = path.resolve(
    worktreeIndex === -1
      ? path.join(path.dirname(checkout), "paseo-sync")
      : syncArgs[worktreeIndex + 1],
  );
  const messagePath = path.join(workerDir, "message.md");
  const message = syncBgMessage({
    code,
    syncArgs,
    reportPath: path.join(syncDir, "last-report.md"),
    logPath: stderrPath,
    checkout,
    worktree,
  });
  writeFileSync(messagePath, scriptMessage(message));
  const sent = spawnSync(
    paseoCli(),
    ["send", notifyId, "--prompt-file", messagePath, "--no-wait"],
    { encoding: "utf8" },
  );
  const log = `[fork-sync-bg] send to ${notifyId}: exit ${sent.status}\n${sent.stdout}${sent.stderr}`;
  writeFileSync(path.join(workerDir, "send.log"), log);
  process.stderr.write(log);
  return sent.status === 0 ? 0 : 1;
}

/** `paseo job start|end`; never fails the sync. Returns the job id from `start`, or null. */
function scriptJob(args) {
  const run = spawnSync(paseoCli(), ["job", ...args, "--json"], { encoding: "utf8" });
  if (run.status !== 0) {
    process.stderr.write(`[fork-sync-bg] paseo job ${args[0]}: exit ${run.status}\n${run.stderr}`);
    return null;
  }
  try {
    return JSON.parse(run.stdout).jobId ?? null;
  } catch {
    return null;
  }
}
