import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  createWriteStream,
  existsSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import log from "electron-log/main";
import type {
  ForkFeed,
  ForkFeedBuild,
  ForkUpdateChange,
  ForkUpdateResolution,
} from "@getpaseo/server/fork-updates";
import {
  forkSmokeCommand,
  readForkBuild,
  readReady,
  type ForkBuildIdentity,
  type ForkPrefetchRun,
  type ForkPrefetchState,
  type ForkUpdater,
  type ForkUpdateRun,
} from "./fork-update.js";
import { FORK_SWAP_SCRIPT } from "./fork-update-swap.js";

// Fork-only (Khang5687/paseo): updates for a fork Mac app that cannot reach the owner's build
// host. It reads the GitHub feed `mac-updates.json` that `scripts/fork-mac-publish.mjs` uploads,
// downloads, checks and smoke-tests the newest Mac build, and Restart swaps the app through a
// detached script that puts the old app back when the new one does not start. See
// docs/fork-updates.md.

const FEED_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
// A release asset name; anything else could point outside the release.
const ASSET_NAME = /^[\w.-]+\.tgz$/;
// The end of a failed tool's output that the card and Settings › About get.
const OUTPUT_TAIL_CHARS = 1_500;
// macOS background priority (efficiency cores, throttled disk) for the background download's
// unpack and checks.
const MAC_LOW_PRIORITY = ["/usr/sbin/taskpolicy", "-b"];

interface FeedAnswer {
  feed: ForkFeed;
  resolution: ForkUpdateResolution;
}

/** The feed's answer in the shape the app already reads from a build host. */
export interface ForkGithubStatus {
  status: {
    feed: true;
    newest: { id: string; sha: string; builtAt: string; path: null; bytes: null } | null;
    updateAvailable: boolean;
    changes: ForkUpdateChange[];
    builds: { id: string; sha: string; builtAt: string; changes: ForkUpdateChange[] }[];
  };
  /** The last Restart that did not finish, from `update-failed.json`. */
  failed: ForkGithubFailure | null;
}

/**
 * `rolledBack`: the build was installed but did not start, and the old app came back; the window
 * does not offer that build again. Otherwise nothing was replaced and Restart may try again.
 */
export interface ForkGithubFailure {
  sha: string;
  rolledBack: boolean;
  message: string;
}

export interface ForkGithubUpdater extends ForkUpdater {
  /** Reads the feed. A 404, a 403 or 429 limit, or no network is no news: the last answer stays. */
  status(): Promise<ForkGithubStatus | null>;
  /** The new app says it started (its daemon is up); the swap script waits for this. */
  markLaunched(): void;
}

export interface ForkGithubUpdaterInput {
  home: string;
  feedUrl: string;
  build: ForkBuildIdentity;
  /** The installed app, e.g. /Applications/Paseo.app. */
  bundlePath: string;
  /** This window's main process; the swap starts once it exits. */
  pid: number;
  /** Stops the daemon and quits the window; called once the swap script runs. */
  quit: () => Promise<void>;
  codesign?: string;
  fetch?: typeof fetch;
  /** Environment of the swap script and the smoke launch. */
  env?: NodeJS.ProcessEnv;
  /** Command prefix for the background download's unpack and checks; `taskpolicy -b` on macOS. */
  lowPriority?: string[];
  now?: () => Date;
}

/** Why Restart cannot replace the app where it runs, or null when it can. */
export function bundleRefusal(bundlePath: string): string | null {
  if (!bundlePath.endsWith(".app")) {
    return `Paseo is not running from an app bundle (${bundlePath}).`;
  }
  // Gatekeeper runs an app opened straight from Downloads from a random read-only copy.
  const moveFirst =
    "Move Paseo to Applications first (or ~/Applications), open it from there, then tap Restart.";
  if (bundlePath.includes("/AppTranslocation/")) return moveFirst;
  try {
    accessSync(path.dirname(bundlePath), constants.W_OK);
    accessSync(bundlePath, constants.W_OK);
  } catch {
    return `Paseo cannot replace itself in ${path.dirname(bundlePath)}. ${moveFirst}`;
  }
  return null;
}

export function createForkGithubUpdater(input: ForkGithubUpdaterInput): ForkGithubUpdater {
  const fetchImpl = input.fetch ?? fetch;
  const codesign = input.codesign ?? "codesign";
  const now = input.now ?? (() => new Date());
  const env = input.env ?? process.env;
  const lowPriority = input.lowPriority ?? (process.platform === "darwin" ? MAC_LOW_PRIORITY : []);
  const dir = path.join(input.home, "fork-daemon");
  const prefetchedDir = path.join(dir, "prefetched");
  const readyPath = path.join(prefetchedDir, "ready.json");
  const logPath = path.join(dir, "update.log");
  const launchedPath = path.join(dir, "launched.json");
  const failedPath = path.join(dir, "update-failed.json");
  const swapPath = path.join(dir, "github-swap.sh");

  let latest: FeedAnswer | null = null;
  let run: ForkUpdateRun = { status: "idle" };
  let prefetchRun: ForkPrefetchRun = { status: "idle" };
  let download: { buildId: string; promise: Promise<void> } | null = null;
  let launched = false;

  const fail = (message: string): ForkUpdateRun => {
    run = { status: "failed", exitCode: null, message, logPath };
    return run;
  };

  const prefetchState = (): ForkPrefetchState => ({
    run: prefetchRun,
    ready: prefetchRun.status === "running" ? null : readReady(readyPath),
  });

  const newestMacBuild = (): ForkFeedBuild | null => latest?.resolution.newest ?? null;

  // It brings zod along, which the app must not load while it starts (desktop-startup.test.ts).
  // A failure here is a broken app, not a missing network, so it gets its own line in the log.
  const loadFeedReader = () =>
    import("@getpaseo/server/fork-updates").catch((error: unknown) => {
      log.error(
        "[fork-update] The update code did not load; this app cannot update itself.",
        error,
      );
      return null;
    });

  async function fetchFeed(): Promise<FeedAnswer | null> {
    const reader = await loadFeedReader();
    if (!reader) return null;
    try {
      const response = await fetchImpl(input.feedUrl, {
        signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
        headers: { accept: "application/json" },
      });
      if (!response.ok) return null;
      const feed = reader.parseForkFeed(await response.text());
      const installed = { platform: "mac", sha: input.build.sha } as const;
      return { feed, resolution: reader.resolveForkUpdate(feed, installed) };
    } catch {
      return null;
    }
  }

  // Download, check size and sha256, unpack, check signature and build, run the smoke launch
  // packed beside the app, then ready.json last. `background`: the download nobody waits for; its
  // unpack and checks run at low priority. The smoke launch never does: it starts a whole app
  // under a 60 s deadline.
  async function fetchBuild(build: ForkFeedBuild, background: boolean): Promise<void> {
    const low = { prefix: background ? lowPriority : [] };
    const mac = build.mac;
    if (!mac || typeof mac.bytes !== "number" || typeof mac.sha256 !== "string") {
      throw new Error(`The feed has no size or sha256 for build ${build.id}.`);
    }
    const asset = mac.path;
    if (!ASSET_NAME.test(asset)) throw new Error(`The feed names an odd file: ${asset}`);
    await rm(prefetchedDir, { recursive: true, force: true });
    await mkdir(prefetchedDir, { recursive: true });
    const tarball = path.join(prefetchedDir, asset);
    const response = await fetchImpl(new URL(asset, input.feedUrl), {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) {
      throw new Error(`Download of ${asset} failed: HTTP ${response.status}.`);
    }
    const hash = createHash("sha256");
    let bytes = 0;
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          hash.update(chunk);
          bytes += chunk.length;
          callback(null, chunk);
        },
      }),
      createWriteStream(tarball),
    );
    if (bytes !== mac.bytes) {
      throw new Error(`Downloaded ${bytes} bytes of ${asset}; the feed says ${mac.bytes}.`);
    }
    const sha256 = hash.digest("hex");
    if (sha256 !== mac.sha256) {
      throw new Error(`${asset} has sha256 ${sha256}; the feed says ${mac.sha256}.`);
    }
    await runTool("tar", ["-xzf", tarball, "-C", prefetchedDir], low);
    await rm(tarball, { force: true });
    const app = path.join(prefetchedDir, "Paseo.app");
    if (!existsSync(app)) throw new Error(`${asset} has no Paseo.app.`);
    // What would keep the app from opening (fork-update.sh check_signature).
    await runTool(codesign, ["--verify", "--deep", "--strict", app], low);
    const details = await runTool(
      codesign,
      ["-dv", path.join(app, "Contents", "MacOS", "Paseo")],
      low,
    );
    if (/flags=.*runtime/.test(details)) {
      throw new Error("The new app is ad-hoc signed with hardened runtime and would not open.");
    }
    const unpacked = readForkBuild(path.join(app, "Contents", "Resources"));
    if (unpacked?.sha !== build.sha) {
      throw new Error(
        `The app in ${asset} is build ${unpacked?.sha ?? "unknown"}; the feed says ${build.sha}.`,
      );
    }
    const smoke = forkSmokeCommand(app);
    if (!existsSync(smoke.args[0] ?? "")) {
      throw new Error(
        `${asset} has no smoke launch (fork-smoke/); it was built before builds had one.`,
      );
    }
    await runTool(smoke.command, smoke.args, {
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
      label: "The smoke launch of the new app",
    });
    const ready = `${JSON.stringify({ id: build.id, sha: build.sha, builtAt: build.builtAt, app })}\n`;
    await writeFile(`${readyPath}.tmp`, ready);
    await rename(`${readyPath}.tmp`, readyPath);
  }

  // One download at a time; a second ask for the same build joins it.
  function startDownload(build: ForkFeedBuild, background: boolean): Promise<void> {
    if (download?.buildId === build.id) return download.promise;
    prefetchRun = { status: "running", buildId: build.id, startedAt: now().toISOString() };
    const fetchAndRecord = async () => {
      try {
        await fetchBuild(build, background);
      } catch (error) {
        prefetchRun = {
          status: "failed",
          buildId: build.id,
          exitCode: null,
          message: errorMessage(error),
          logPath,
        };
        throw error;
      }
      prefetchRun = { status: "done", buildId: build.id };
    };
    const promise = fetchAndRecord();
    const current = { buildId: build.id, promise };
    download = current;
    void promise
      .catch(() => undefined)
      .finally(() => {
        if (download === current) download = null;
      });
    return promise;
  }

  async function installNewest(build: ForkFeedBuild): Promise<void> {
    // A download of another build finishes first; it shares the folder.
    if (download && download.buildId !== build.id) await download.promise.catch(() => undefined);
    if (readReady(readyPath)?.sha !== build.sha) await startDownload(build, false);
    const ready = JSON.parse(readFileSync(readyPath, "utf8")) as { app: string };
    rmSync(launchedPath, { force: true });
    rmSync(failedPath, { force: true });
    writeFileSync(swapPath, FORK_SWAP_SCRIPT, { mode: 0o755 });
    const swapLog = openSync(logPath, "w");
    try {
      const child = spawn(
        "/bin/bash",
        [swapPath, String(input.pid), ready.app, input.bundlePath, build.sha, build.id, dir],
        { detached: true, stdio: ["ignore", swapLog, swapLog], env: input.env ?? process.env },
      );
      child.unref();
    } finally {
      closeSync(swapLog);
    }
    await input.quit();
  }

  return {
    async status(): Promise<ForkGithubStatus | null> {
      latest = (await fetchFeed()) ?? latest;
      if (!latest) return null;
      const { feed, resolution } = latest;
      const newest = resolution.newest;
      return {
        status: {
          feed: true,
          newest: newest
            ? { id: newest.id, sha: newest.sha, builtAt: newest.builtAt, path: null, bytes: null }
            : null,
          updateAvailable: resolution.updateAvailable,
          changes: resolution.changes,
          builds: feed.builds.map(({ id, sha, builtAt, changes }) => ({
            id,
            sha,
            builtAt,
            changes,
          })),
        },
        failed: readFailure(failedPath),
      };
    },
    markLaunched(): void {
      if (launched) return;
      launched = true;
      try {
        writeFileSync(
          launchedPath,
          `${JSON.stringify({ sha: input.build.sha, at: now().toISOString() })}\n`,
        );
      } catch {
        launched = false;
      }
    },
    state(): ForkUpdateRun {
      return run;
    },
    install(): ForkUpdateRun {
      if (run.status === "running") return run;
      const refusal = bundleRefusal(input.bundlePath);
      if (refusal) return fail(refusal);
      const build = newestMacBuild();
      if (!build) return fail("No Mac build in the update feed yet. Try again in a few minutes.");
      run = { status: "running", startedAt: now().toISOString() };
      installNewest(build).catch((error: unknown) => fail(errorMessage(error)));
      return run;
    },
    prefetchState,
    prefetch(buildId: string): ForkPrefetchState {
      if (prefetchRun.status === "running" || run.status === "running") return prefetchState();
      if (prefetchRun.status === "done" && prefetchRun.buildId === buildId) return prefetchState();
      const build = newestMacBuild();
      if (!build || build.id !== buildId) return prefetchState();
      startDownload(build, true).catch(() => undefined);
      return prefetchState();
    },
  };
}

function readFailure(failedPath: string): ForkGithubFailure | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(failedPath, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const { sha, rolledBack, message } = raw as Record<string, unknown>;
    if (typeof sha !== "string" || !sha) return null;
    return {
      sha,
      rolledBack: rolledBack === true,
      message: typeof message === "string" ? message : "",
    };
  } catch {
    return null;
  }
}

/**
 * Runs a tool; resolves with its stdout and stderr, rejects with the end of them when it fails.
 * `prefix` runs it through another command (`taskpolicy -b`); `label` names it in the error.
 */
function runTool(
  command: string,
  args: string[],
  options: { prefix?: string[]; env?: NodeJS.ProcessEnv; label?: string } = {},
): Promise<string> {
  const [program = command, ...prefixArgs] = [...(options.prefix ?? []), command];
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...prefixArgs, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: options.env,
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve(output);
        return;
      }
      const name = options.label ?? path.basename(command);
      const tail = output.trim().slice(-OUTPUT_TAIL_CHARS);
      reject(new Error(`${name} failed: ${tail || `exit ${code}`}`));
    });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
