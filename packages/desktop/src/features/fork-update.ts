import { spawn } from "node:child_process";
import { accessSync, closeSync, constants, openSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// Fork-only (Khang5687/paseo): the window's Restart button for fork builds. See
// docs/fork-updates.md.

/** The fork main commit this app was built from; `scripts/fork-mac-app.mjs` writes it. */
export interface ForkBuildIdentity {
  id: string | null;
  sha: string;
  builtAt: string | null;
}

export function readForkBuild(resourcesPath: string): ForkBuildIdentity | null {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(path.join(resourcesPath, "fork-build.json"), "utf8"),
    );
    if (typeof raw !== "object" || raw === null) return null;
    const { id, sha, builtAt } = raw as Record<string, unknown>;
    if (typeof sha !== "string" || !sha) return null;
    return {
      id: typeof id === "string" ? id : null,
      sha,
      builtAt: typeof builtAt === "string" ? builtAt : null,
    };
  } catch {
    return null;
  }
}

export type ForkUpdateRun =
  | { status: "idle" }
  | { status: "running"; startedAt: string }
  // The script ended without restarting this window: it failed or refused. `message` is the
  // end of its log, which says why.
  | { status: "failed"; exitCode: number | null; message: string; logPath: string };

const LOG_TAIL_CHARS = 1_500;

export interface ForkUpdater {
  state(): ForkUpdateRun;
  install(): ForkUpdateRun;
}

/**
 * Runs `$PASEO_HOME/fork-daemon/update`, which `scripts/fork-update.sh` writes on the Mac: it runs
 * `fork-update.sh --install` from the owner's checkout. The script quits this window, replaces the
 * app and opens it again, so a run that succeeds never reports back; one that stops early leaves
 * this process alive and shows why.
 */
export function createForkUpdater(input: { home: string; now?: () => Date }): ForkUpdater {
  const now = input.now ?? (() => new Date());
  const updater = path.join(input.home, "fork-daemon", "update");
  const logPath = path.join(input.home, "fork-daemon", "update.log");
  let run: ForkUpdateRun = { status: "idle" };

  const fail = (exitCode: number | null, message: string): ForkUpdateRun => {
    run = { status: "failed", exitCode, message, logPath };
    return run;
  };

  return {
    state(): ForkUpdateRun {
      return run;
    },
    install(): ForkUpdateRun {
      if (run.status === "running") return run;
      try {
        if (!statSync(updater).isFile()) throw new Error("not a file");
        accessSync(updater, constants.X_OK);
      } catch {
        return fail(
          null,
          `${updater} is missing. Run scripts/fork-update.sh --install once on this Mac; it writes it.`,
        );
      }
      const log = openSync(logPath, "w");
      try {
        // Detached, in its own process group: it outlives this window, which it quits.
        const child = spawn(updater, [], { detached: true, stdio: ["ignore", log, log] });
        run = { status: "running", startedAt: now().toISOString() };
        child.once("error", (error) => fail(null, error.message));
        child.once("exit", (code, signal) => {
          const tail = readLogTail(logPath);
          fail(code, tail || (signal ? `Stopped by ${signal}` : `Exited with code ${code}`));
        });
        child.unref();
      } finally {
        closeSync(log);
      }
      return run;
    },
  };
}

function readLogTail(logPath: string): string {
  try {
    return readFileSync(logPath, "utf8").trim().slice(-LOG_TAIL_CHARS);
  } catch {
    return "";
  }
}
