#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Starts the daemon of a finished build once, on a home and a port of its own, and stops it again.
// scripts/fork-remote-daemon.sh runs it before a build becomes the next one, so a build that cannot
// start is found while the old daemon still runs. The Mac does the same with its smoke launch.
//
//   node fork-try-daemon.mjs <build>      <build> is a checkout with built packages
//
// It never sees the real home: HOME, PASEO_HOME and the temp folder are one throwaway folder, and
// nothing of the caller's environment but PATH goes in. No chats, no relay, no speech models.
// Linux only. Exit 0 when it answered, 1 when not, with the reason in the last line.
import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const STOP_MS = 20_000;
const seconds = Number(process.env.FORK_DAEMON_SERVING_SECONDS || 180);
const run = promisify(execFile);
const log = (message) => process.stderr.write(`[fork-try-daemon] ${message}\n`);

const CONFIG = {
  version: 1,
  daemon: { relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
  features: { dictation: { enabled: false }, voiceMode: { enabled: false } },
};

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function parseEntry(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** The line that says why: the first error Node threw, else what the log calls one, else the last. */
function firstError(output) {
  const lines = output.split("\n").map((line) => line.trim());
  const thrown = lines.find((line) => /^(Uncaught )?\w*Error\b.*: /.test(line));
  if (thrown) return thrown;
  const logged = lines.map(parseEntry).find((entry) => entry?.level >= 50);
  if (logged) return logged.err?.message ?? logged.msg;
  return lines.findLast(Boolean) ?? "it wrote nothing";
}

/** Every process started with this home, the detached ones too. */
function processesOf(home) {
  return readdirSync("/proc").filter((name) => {
    if (!/^\d+$/.test(name)) return false;
    try {
      const environment = readFileSync(`/proc/${name}/environ`, "utf8").split("\0");
      return environment.includes(`PASEO_HOME=${home}`);
    } catch {
      return false; // it ended, or belongs to someone else
    }
  });
}

async function stop(daemon, ended, home) {
  daemon.kill("SIGTERM");
  await Promise.race([ended, sleep(STOP_MS, null, { ref: false })]);
  for (const pid of processesOf(home)) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // it ended by itself
    }
  }
}

/** Null when the daemon of `build` answered its own CLI, else why it did not. */
async function tryDaemon(build) {
  const home = mkdtempSync(path.join(os.tmpdir(), "paseo-try-"));
  const temp = path.join(home, "tmp");
  mkdirSync(temp);
  writeFileSync(path.join(home, "config.json"), JSON.stringify(CONFIG));
  const env = {
    PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
    LANG: "C.UTF-8",
    HOME: home,
    TMPDIR: temp,
    PASEO_HOME: home,
    PASEO_LISTEN: `127.0.0.1:${await freePort()}`,
  };
  const cli = path.join(build, "packages/cli/bin/paseo");
  const daemon = spawn(cli, ["daemon", "run"], {
    cwd: home,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [daemon.stdout, daemon.stderr]) {
    stream.setEncoding("utf8").on("data", (text) => (output += text));
  }
  const over = new AbortController();
  const { signal } = over;
  const ended = new Promise((resolve) => {
    daemon.once("close", () => {
      over.abort(firstError(output));
      resolve();
    });
  });
  daemon.once("error", (error) => over.abort(`Error: ${error.message}`));
  for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => over.abort(`got ${name}`));

  try {
    const deadline = Date.now() + seconds * 1000;
    while (!signal.aborted && Date.now() < deadline) {
      await sleep(500, null, { signal }).catch(() => {});
      if (signal.aborted) break;
      const status = await run(cli, ["daemon", "status", "--json"], { cwd: home, env }).catch(
        () => null,
      );
      if (status && parseEntry(status.stdout)?.connectedDaemon === "reachable") return null;
    }
    process.stderr.write(output.split("\n").slice(-60).join("\n"));
    return signal.reason ?? `no answer within ${seconds} s; last line: ${firstError(output)}`;
  } finally {
    await stop(daemon, ended, home);
    rmSync(home, { recursive: true, force: true });
  }
}

const build = path.resolve(process.argv[2]);
const started = Date.now();
const reason = await tryDaemon(build);
if (reason === null) {
  log(
    `${path.basename(build)} starts and answers (${Math.round((Date.now() - started) / 1000)} s)`,
  );
} else {
  log(`${path.basename(build)} does not start: ${reason}`);
  process.exitCode = 1;
}
