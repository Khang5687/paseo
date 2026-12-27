// Fork-only (Khang5687/paseo); never upstreamed.
// The build host runs one big job at a time, across all agents and projects: `heavy <command>` waits
// for its turn and for free memory (agent-home docs/heavy.md). Every step of a fork build that takes
// more than about 2 GB goes through here: installs, workspace builds, web exports, Gradle, the check.
// On 23 Dec 2026 a web export, Gradle and an install ran side by side and the host ran out of memory.
//
// Take the turn before any lock of our own: the job that has the turn may want that lock too.
import { spawnSync } from "node:child_process";

/** The command and arguments to run instead, or the same ones where there is no `heavy`. */
export function heavy(command, args, env = process.env) {
  // A GitHub machine has no agents beside it. Inside a heavy job another `heavy` runs straight on.
  if (env.GITHUB_ACTIONS === "true") return [command, args];
  const found = spawnSync("sh", ["-c", "command -v heavy"], { env }).status === 0;
  return found ? ["heavy", [command, ...args]] : [command, args];
}

/** Runs this whole script again in the `heavy` line and ends with its status, unless it is there. */
export function waitForTurn() {
  if (process.env.HEAVY_HELD === "1") return;
  const [command, args] = heavy(process.execPath, process.argv.slice(1));
  if (command !== "heavy") return;
  const { status } = spawnSync(command, args, { stdio: "inherit" });
  process.exit(status ?? 1);
}
