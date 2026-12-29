#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// "Build it" without an agent babysitting it. Starts scripts/fork-build.mjs detached and returns
// at once; when the build ends, one message with the result goes to the agent that asked. See
// "Build it" in CLAUDE.md.
//
//   node scripts/fork-build-bg.mjs --notify <agent-id> --pr 81 --pr 83
//
// `--checked` in place of --pr takes the newest merge of ready PRs that already passed its check
// (fork-check-ahead.mjs), so the build does not wait for one; a PR that turned ready since waits for
// the next build. Every other argument (--pr, --no-e2e, --no-android, --dry-run) goes to fork-build.mjs. The build
// runs as a transient systemd user service (paseo-fork-build-<time>), so it survives the asking
// agent, its turn, and the daemon restarting it. A second build is refused while one runs. Logs,
// the result file and the message go to ~/.paseo-fork-build/bg-<time>/. The woken agent gets the
// summary on green, and on a conflict or a failed check a message that names the PRs and the
// next step (buildMessage in fork-build-lib.mjs).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  activeForkBuild,
  buildMessage,
  CHECKED_SET,
  checkedSet,
  checkoutProblem,
  gitRoot,
  paseoCli,
  scriptMessage,
} from "./fork-build-lib.mjs";

const argv = process.argv.slice(2);
const takeFlag = (name) => {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const [, value] = argv.splice(index, 2);
  return value;
};

const workerDir = takeFlag("--worker");
const notifyId = takeFlag("--notify");
if (!notifyId) {
  process.stderr.write(
    "usage: node scripts/fork-build-bg.mjs --notify <agent-id> [--checked | --pr N...] [--no-e2e] [--no-android] [--dry-run]\n",
  );
  process.exit(2);
}
const buildArgs = argv.flatMap((arg) => (arg === "--checked" ? checkedArgs() : [arg]));
const prs = buildArgs.flatMap((arg, i) => (buildArgs[i - 1] === "--pr" ? [arg] : []));

if (workerDir) process.exit(await runWorker());
launch();

function checkedArgs() {
  const listed = spawnSync("git", ["ls-remote", "origin", "refs/heads/main"], {
    cwd: gitRoot(),
    encoding: "utf8",
  });
  const set = checkedSet({
    passed: existsSync(CHECKED_SET) ? JSON.parse(readFileSync(CHECKED_SET, "utf8")) : null,
    base: listed.stdout.split("\t")[0],
    handoff: readFileSync(path.join(os.homedir(), "git/paseo-HANDOFF.md"), "utf8"),
  });
  if (set.problem) {
    process.stderr.write(`Not starting the build: ${set.problem}. Name the PRs with --pr.\n`);
    process.exit(1);
  }
  const list = (numbers) => numbers.map((pr) => `#${pr}`).join(", ");
  process.stdout.write(`Building ${list(set.prs)}, checked in ${set.runUrl}\n`);
  if (set.waiting.length > 0) {
    process.stdout.write(`Ready but not checked yet, for the next build: ${list(set.waiting)}\n`);
  }
  return set.prs.flatMap((pr) => ["--pr", String(pr)]);
}

function launch() {
  const root = gitRoot();
  // Refuse here, before detaching, so the asking agent sees the reason at once instead of in a
  // message later. A dry run is read-only and may start anywhere.
  const problem = buildArgs.includes("--dry-run") ? null : checkoutProblem(root);
  if (problem) {
    process.stderr.write(`Not starting the build: ${problem}\n`);
    process.exit(1);
  }
  const running = activeForkBuild();
  if (running) {
    process.stderr.write(`A fork build is already running:\n${running}\n`);
    process.exit(3);
  }
  const stamp = new Date()
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "");
  const dir = path.join(os.homedir(), ".paseo-fork-build", `bg-${stamp}`);
  mkdirSync(dir, { recursive: true });
  const unit = `paseo-fork-build-${stamp}`;
  // The unit's environment is clean (no SSH_* variables, which would attach test terminals to the
  // owner's tmux); a login shell brings mise's PATH. Only the daemon target and the e2e worker
  // override (fork-check's E2E_WORKERS) are passed through.
  const forwarded = ["PASEO_HOME", "PASEO_HOST", "PASEO_LISTEN", "E2E_WORKERS"]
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
      path.join(root, "scripts/fork-build-bg.mjs"),
      "--worker",
      dir,
      "--notify",
      notifyId,
      ...buildArgs,
    ],
    { encoding: "utf8" },
  );
  if (started.status !== 0) {
    process.stderr.write(`systemd-run failed: ${started.stderr}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `Fork build started as ${unit}.\n` +
      `One message goes to agent ${notifyId} when it ends. Do not wait on it; end your turn.\n` +
      `Progress: tail -f ${dir}/stderr.log   Stop: systemctl --user stop ${unit}\n`,
  );
}

async function runWorker() {
  const resultPath = path.join(workerDir, "result.json");
  const stdoutPath = path.join(workerDir, "stdout.log");
  const stdout = openSync(stdoutPath, "w");
  const stderrPath = path.join(workerDir, "stderr.log");
  const stderr = openSync(stderrPath, "w");
  const root = gitRoot();
  // The asking agent's chat shows the build as a job row with time left (docs/script-jobs.md).
  // Dry runs get their own name so their short times never feed a real build's estimate.
  const dryRun = buildArgs.includes("--dry-run");
  const jobId = scriptJob([
    "start",
    "--name",
    dryRun ? "Fork build (dry run)" : "Fork build",
    "--agent",
    notifyId,
    "--log",
    stderrPath,
    "--pid",
    String(process.pid),
  ]);
  const exitCode = await new Promise((resolve) => {
    const child = spawn("node", [path.join(root, "scripts/fork-build.mjs"), ...buildArgs], {
      cwd: root,
      env: { ...process.env, PASEO_FORK_BUILD_RESULT: resultPath },
      stdio: ["ignore", stdout, stderr],
    });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
  closeSync(stdout);
  closeSync(stderr);

  const result = existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, "utf8")) : null;
  if (jobId) {
    const code = result?.code ?? exitCode;
    const skipped = result?.skipped?.length ?? 0;
    const ok = result !== null && code === 0;
    let line = `exit ${code}`;
    if (result === null) line = "crashed before it wrote a result";
    else if (ok) line = skipped > 0 ? `build OK, ${skipped} PR(s) skipped` : "build OK";
    scriptJob(["end", jobId, "--status", ok ? "ok" : "failed", "--summary", line]);
  }
  const summaryPath = result?.summaryPath;
  const summary =
    summaryPath && existsSync(summaryPath)
      ? readFileSync(summaryPath, "utf8")
      : readFileSync(stdoutPath, "utf8") || "(fork-build wrote no summary)";
  const messagePath = path.join(workerDir, "message.md");
  const message = buildMessage({ result, exitCode, summary, notifyId, prs, logDir: workerDir });
  writeFileSync(messagePath, scriptMessage(message));
  const sent = spawnSync(
    paseoCli(),
    ["send", notifyId, "--prompt-file", messagePath, "--no-wait"],
    { encoding: "utf8" },
  );
  const log = `[fork-build-bg] send to ${notifyId}: exit ${sent.status}\n${sent.stdout}${sent.stderr}`;
  writeFileSync(path.join(workerDir, "send.log"), log);
  process.stderr.write(log);
  return sent.status === 0 ? 0 : 1;
}

/** `paseo job start|end`; never fails the build. Returns the job id from `start`, or null. */
function scriptJob(args) {
  const run = spawnSync(paseoCli(), ["job", ...args, "--json"], { encoding: "utf8" });
  if (run.status !== 0) {
    process.stderr.write(`[fork-build-bg] paseo job ${args[0]}: exit ${run.status}\n${run.stderr}`);
    return null;
  }
  try {
    return JSON.parse(run.stdout).jobId ?? null;
  } catch {
    return null;
  }
}
