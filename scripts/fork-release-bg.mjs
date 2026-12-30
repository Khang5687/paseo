#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// "Release" without an agent babysitting it: starts scripts/fork-release.mjs detached and returns
// at once; when it ends, one message with the result goes to the agent that asked. Same shape as
// fork-build-bg.mjs. See docs/fork-releases.md.
//
//   npm run fork:release -- --notify <agent-id>
//   npm run fork:release -- --dry-run            runs in the foreground and creates nothing
//
// Every other argument (--build, --since) goes to fork-release.mjs. The release runs as a
// transient systemd user service (paseo-fork-release-<time>) so it outlives the asking agent's
// turn. A second release is refused while one runs. Logs, the result file and the message go to
// ~/.paseo-fork-build/release-bg-<time>/.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitRoot, paseoCli, scriptMessage } from "./fork-build-lib.mjs";
import { releaseMessage } from "./fork-release-lib.mjs";

const argv = process.argv.slice(2);
const takeFlag = (name) => {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const [, value] = argv.splice(index, 2);
  return value;
};

const workerDir = takeFlag("--worker");
const notifyId = takeFlag("--notify");
const releaseArgs = argv;
const root = gitRoot();

if (releaseArgs.includes("--dry-run")) {
  const done = spawnSync("node", [path.join(root, "scripts/fork-release.mjs"), ...releaseArgs], {
    cwd: root,
    stdio: "inherit",
  });
  process.exit(done.status ?? 1);
}
if (!notifyId) {
  process.stderr.write(
    "usage: node scripts/fork-release-bg.mjs --notify <agent-id> [--build <id>] [--since <rev>]\n" +
      "       node scripts/fork-release-bg.mjs --dry-run\n",
  );
  process.exit(2);
}

if (workerDir) process.exit(await runWorker());
launch();

function launch() {
  const running = spawnSync(
    "systemctl",
    ["--user", "list-units", "paseo-fork-release-*", "--state=active,activating", "--no-legend"],
    { encoding: "utf8" },
  ).stdout.trim();
  if (running) {
    process.stderr.write(`A fork release is already running:\n${running}\n`);
    process.exit(3);
  }
  const stamp = new Date()
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "");
  const dir = path.join(os.homedir(), ".paseo-fork-build", `release-bg-${stamp}`);
  mkdirSync(dir, { recursive: true });
  const unit = `paseo-fork-release-${stamp}`;
  // A clean environment, and a login shell for mise's PATH, as in fork-build-bg.mjs.
  const started = spawnSync(
    "systemd-run",
    [
      "--user",
      "--quiet",
      "--collect",
      `--unit=${unit}`,
      `--working-directory=${root}`,
      "--setenv=SHELL=/bin/bash",
      "--",
      "/bin/bash",
      "-lc",
      'exec "$@"',
      "bash",
      "mise",
      "exec",
      "--",
      "node",
      path.join(root, "scripts/fork-release-bg.mjs"),
      "--worker",
      dir,
      "--notify",
      notifyId,
      ...releaseArgs,
    ],
    { encoding: "utf8" },
  );
  if (started.status !== 0) {
    process.stderr.write(`systemd-run failed: ${started.stderr}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `Fork release started as ${unit}.\n` +
      `One message goes to agent ${notifyId} when it ends. Do not wait on it; end your turn.\n` +
      `Progress: tail -f ${dir}/stderr.log   Stop: systemctl --user stop ${unit}\n`,
  );
}

async function runWorker() {
  const resultPath = path.join(workerDir, "result.json");
  const stdout = openSync(path.join(workerDir, "stdout.log"), "w");
  const stderrPath = path.join(workerDir, "stderr.log");
  const stderr = openSync(stderrPath, "w");
  // The asking agent's chat shows the release as a job row with time left (docs/script-jobs.md).
  const jobId = scriptJob([
    "start",
    "--name",
    "Fork release",
    "--agent",
    notifyId,
    "--log",
    stderrPath,
    "--pid",
    String(process.pid),
  ]);
  const exitCode = await new Promise((resolve) => {
    const child = spawn("node", [path.join(root, "scripts/fork-release.mjs"), ...releaseArgs], {
      cwd: root,
      env: { ...process.env, PASEO_FORK_RELEASE_RESULT: resultPath },
      stdio: ["ignore", stdout, stderr],
    });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
  closeSync(stdout);
  closeSync(stderr);

  const result = existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, "utf8")) : null;
  if (jobId) {
    const ok = exitCode === 0 && Boolean(result?.url);
    const line = ok
      ? `published ${result.tag}`
      : (result?.error ?? `exit ${exitCode}`).split("\n")[0];
    scriptJob(["end", jobId, "--status", ok ? "ok" : "failed", "--summary", line]);
  }
  const messagePath = path.join(workerDir, "message.md");
  const message = releaseMessage({ result, exitCode, notifyId, logDir: workerDir });
  writeFileSync(messagePath, scriptMessage(message));
  const sent = spawnSync(
    paseoCli(),
    ["send", notifyId, "--prompt-file", messagePath, "--no-wait"],
    {
      encoding: "utf8",
    },
  );
  const log = `[fork-release-bg] send to ${notifyId}: exit ${sent.status}\n${sent.stdout}${sent.stderr}`;
  writeFileSync(path.join(workerDir, "send.log"), log);
  process.stderr.write(log);
  return sent.status === 0 ? 0 : 1;
}

/** `paseo job start|end`; never fails the release. Returns the job id from `start`, or null. */
function scriptJob(args) {
  const run = spawnSync(paseoCli(), ["job", ...args, "--json"], { encoding: "utf8" });
  if (run.status !== 0) {
    process.stderr.write(
      `[fork-release-bg] paseo job ${args[0]}: exit ${run.status}\n${run.stderr}`,
    );
    return null;
  }
  try {
    return JSON.parse(run.stdout).jobId ?? null;
  } catch {
    return null;
  }
}
