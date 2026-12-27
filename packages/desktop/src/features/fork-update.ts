import { spawn } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  openSync,
  readFileSync,
  statSync,
} from "node:fs";
import path from "node:path";

// Fork-only (Khang5687/paseo): the window's Restart button for fork builds, and the background
// download that makes it quick. See docs/fork-updates.md.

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

/**
 * The GitHub feed this build reads when it cannot reach the build host: `updates` in
 * `fork-build.json`, which `scripts/fork-mac-app.mjs` writes. Null for builds without it.
 */
export function readForkFeedUrl(resourcesPath: string): string | null {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(path.join(resourcesPath, "fork-build.json"), "utf8"),
    );
    if (typeof raw !== "object" || raw === null) return null;
    const { updates } = raw as Record<string, unknown>;
    return typeof updates === "string" && updates.startsWith("https://") ? updates : null;
  } catch {
    return null;
  }
}

/**
 * How this Mac updates, chosen once when the window starts. `script`: the owner's Mac, where
 * `scripts/fork-update.sh` wrote the `update` launcher; it fetches from the build host over SSH.
 * `github`: any other Mac whose build names a GitHub feed (`fork-github-update.ts`). A build with
 * neither keeps `script`, whose Restart says the launcher is missing, as before.
 */
export function chooseForkUpdateMode(input: {
  home: string;
  feedUrl: string | null;
}): "script" | "github" {
  if (existsSync(path.join(input.home, "fork-daemon", "update"))) return "script";
  return input.feedUrl ? "github" : "script";
}

export type ForkUpdateRun =
  | { status: "idle" }
  | { status: "running"; startedAt: string }
  // The script ended without restarting this window: it failed or refused. `message` is the
  // end of its log, which says why.
  | { status: "failed"; exitCode: number | null; message: string; logPath: string };

/**
 * The background download of a newer build (`fork-update.sh --prefetch`), for one feed build.
 * `unavailable`: no prefetch launcher yet (it comes with the first Restart on a build that has
 * this feature); Restart then does the whole fetch itself. `waitingCharger`: asked for on battery;
 * it starts by itself when the charger goes in (`chargerOnly`).
 */
export type ForkPrefetchRun =
  | { status: "unavailable" }
  | { status: "idle" }
  | { status: "waitingCharger"; buildId: string }
  | { status: "running"; buildId: string; startedAt: string }
  | { status: "done"; buildId: string }
  | {
      status: "failed";
      buildId: string;
      exitCode: number | null;
      message: string;
      logPath: string;
    };

/** The build `--prefetch` fetched and smoke-tested, from `fork-daemon/prefetched/ready.json`. */
export interface ForkPrefetchReady {
  id: string | null;
  sha: string;
  builtAt: string | null;
}

export interface ForkPrefetchState {
  run: ForkPrefetchRun;
  ready: ForkPrefetchReady | null;
}

const LOG_TAIL_CHARS = 1_500;

export interface ForkUpdater {
  state(): ForkUpdateRun;
  install(): ForkUpdateRun;
  prefetchState(): ForkPrefetchState;
  /** Starts `--prefetch` for the feed's newest build, unless it already runs or ran for it. */
  prefetch(buildId: string): ForkPrefetchState;
}

/** Whether this Mac runs on battery, from Electron's `powerMonitor` in the main process. */
export interface ForkPowerSource {
  onBattery(): boolean;
  /** Calls `listener` each time the charger goes in. */
  onCharger(listener: () => void): void;
}

/**
 * The background download runs on the charger only. On battery a download the window asks for
 * waits, and starts by itself when the charger goes in. One already running is left to finish:
 * stopping it mid smoke launch would leave the test app running. Restart is not held back: it is
 * the owner's own tap.
 */
export function chargerOnly<T extends ForkUpdater>(updater: T, power: ForkPowerSource): T {
  let waiting: string | null = null;
  power.onCharger(() => {
    const buildId = waiting;
    waiting = null;
    if (buildId) updater.prefetch(buildId);
  });
  const prefetchState = (): ForkPrefetchState => {
    const state = updater.prefetchState();
    if (waiting === null || state.run.status === "running") return state;
    return { ...state, run: { status: "waitingCharger", buildId: waiting } };
  };
  return {
    ...updater,
    prefetchState,
    prefetch(buildId: string): ForkPrefetchState {
      if (!power.onBattery()) {
        waiting = null;
        return updater.prefetch(buildId);
      }
      const { run } = updater.prefetchState();
      // Nothing to wait for: it runs, it is done for this build, this Mac has no launcher, or
      // Restart is fetching it now.
      const settled =
        run.status === "running" ||
        run.status === "unavailable" ||
        (run.status === "done" && run.buildId === buildId) ||
        updater.state().status === "running";
      if (settled) return updater.prefetchState();
      waiting = buildId;
      return prefetchState();
    },
  };
}

/**
 * The smoke launch the build host packs beside Paseo.app (`scripts/fork-mac-smoke.mjs`), run by
 * the new app's Plugin Helper as Node: what the CLI shim does, so it shows no Dock icon and the Mac
 * needs no Node or checkout build of its own.
 */
export function forkSmokeCommand(app: string): { command: string; args: string[] } {
  return {
    command: path.join(
      app,
      "Contents",
      "Frameworks",
      "Paseo Helper (Plugin).app",
      "Contents",
      "MacOS",
      "Paseo Helper (Plugin)",
    ),
    args: [path.join(path.dirname(app), "fork-smoke", "smoke.cjs"), "--app", app],
  };
}

/**
 * Runs the launchers `scripts/fork-update.sh` writes into `$PASEO_HOME/fork-daemon` on the Mac.
 * `update` runs `fork-update.sh --install` from the install checkout (`~/git/paseo-install`, never
 * the owner's checkout; docs/fork-updates.md "The install checkout"): it quits this window,
 * replaces the app and opens it again, so a run that succeeds never reports back; one that stops
 * early leaves this process alive and shows why. `prefetch` runs `fork-update.sh --prefetch`,
 * which leaves a smoke-tested copy for `update` to install in seconds.
 */
export function createForkUpdater(input: { home: string; now?: () => Date }): ForkUpdater {
  const now = input.now ?? (() => new Date());
  const dir = path.join(input.home, "fork-daemon");
  const updater = path.join(dir, "update");
  const logPath = path.join(dir, "update.log");
  const prefetcher = path.join(dir, "prefetch");
  const prefetchLogPath = path.join(dir, "prefetch.log");
  const readyPath = path.join(dir, "prefetched", "ready.json");
  let run: ForkUpdateRun = { status: "idle" };
  let prefetchRun: ForkPrefetchRun = { status: "idle" };

  const fail = (exitCode: number | null, message: string): ForkUpdateRun => {
    run = { status: "failed", exitCode, message, logPath };
    return run;
  };

  const prefetchState = (): ForkPrefetchState => ({
    run:
      prefetchRun.status === "idle" && !isExecutableFile(prefetcher)
        ? { status: "unavailable" }
        : prefetchRun,
    ready: prefetchRun.status === "running" ? null : readReady(readyPath),
  });

  return {
    state(): ForkUpdateRun {
      return run;
    },
    install(): ForkUpdateRun {
      if (run.status === "running") return run;
      if (!isExecutableFile(updater)) {
        return fail(
          null,
          `${updater} is missing. Run scripts/fork-update.sh --install once on this Mac; it writes it.`,
        );
      }
      // A prefetch still running is fine: the install waits for it, then uses what it fetched.
      run = { status: "running", startedAt: now().toISOString() };
      runLauncher(updater, logPath, {
        onError: (message) => fail(null, message),
        onExit: (code, signal) => {
          const tail = readLogTail(logPath);
          fail(code, tail || (signal ? `Stopped by ${signal}` : `Exited with code ${code}`));
        },
      });
      return run;
    },
    prefetchState,
    prefetch(buildId: string): ForkPrefetchState {
      const current = prefetchRun;
      // A running one is left alone, and so is one that finished for this build. A failed one
      // starts again: the window asks again only for Retry or a newer build.
      if (current.status === "running" || run.status === "running") return prefetchState();
      if (current.status === "done" && current.buildId === buildId) return prefetchState();
      if (!isExecutableFile(prefetcher)) return prefetchState();
      prefetchRun = { status: "running", buildId, startedAt: now().toISOString() };
      const failPrefetch = (exitCode: number | null, message: string) => {
        prefetchRun = { status: "failed", buildId, exitCode, message, logPath: prefetchLogPath };
      };
      runLauncher(prefetcher, prefetchLogPath, {
        onError: (message) => failPrefetch(null, message),
        onExit: (code, signal) => {
          if (code === 0) {
            prefetchRun = { status: "done", buildId };
            return;
          }
          const tail = readLogTail(prefetchLogPath);
          failPrefetch(
            code,
            tail || (signal ? `Stopped by ${signal}` : `Exited with code ${code}`),
          );
        },
      });
      return prefetchState();
    },
  };
}

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Detached, in its own process group: it outlives this window, which `update` quits.
function runLauncher(
  launcher: string,
  logPath: string,
  handlers: {
    onError: (message: string) => void;
    onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
  },
): void {
  const log = openSync(logPath, "w");
  try {
    const child = spawn(launcher, [], { detached: true, stdio: ["ignore", log, log] });
    child.once("error", (error) => handlers.onError(error.message));
    child.once("exit", handlers.onExit);
    child.unref();
  } finally {
    closeSync(log);
  }
}

export function readReady(readyPath: string): ForkPrefetchReady | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(readyPath, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const { id, sha, builtAt, app } = raw as Record<string, unknown>;
    if (typeof sha !== "string" || !sha) return null;
    // The app is what Restart installs; a marker without it is not ready.
    if (typeof app !== "string" || !existsSync(app)) return null;
    return {
      id: typeof id === "string" ? id : null,
      sha,
      builtAt: typeof builtAt === "string" ? builtAt : null,
    };
  } catch {
    return null;
  }
}

function readLogTail(logPath: string): string {
  try {
    return readFileSync(logPath, "utf8").trim().slice(-LOG_TAIL_CHARS);
  } catch {
    return "";
  }
}
