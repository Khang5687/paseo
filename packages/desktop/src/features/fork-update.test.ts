import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createForkGithubUpdater, type ForkGithubUpdaterInput } from "./fork-github-update";
import {
  chargerOnly,
  chooseForkUpdateMode,
  createForkUpdater,
  readForkBuild,
  readForkFeedUrl,
  type ForkPowerSource,
} from "./fork-update";

const homes: string[] = [];

function makeHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-fork-update-"));
  homes.push(home);
  return home;
}

// Stands in for a launcher fork-update.sh writes (`update` or `prefetch`): runs a body, exits.
function writeLauncher(home: string, name: string, body: string): void {
  const launcher = path.join(home, "fork-daemon", name);
  mkdirSync(path.dirname(launcher), { recursive: true });
  writeFileSync(launcher, `#!/bin/sh\n${body}\n`);
  chmodSync(launcher, 0o755);
}

const children: ChildProcess[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  // Fake app processes the swap tests start under a temp bundle path.
  for (const home of homes) spawnSync("pkill", ["-KILL", "-f", home]);
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("fork update Restart", () => {
  it("runs the update launcher, and shows why when it stops without restarting the window", async () => {
    const home = makeHome();
    const ran = path.join(home, "ran");
    writeLauncher(
      home,
      "update",
      `touch "${ran}"\necho "Check out fork main with a clean tree first."\nexit 1`,
    );
    const updater = createForkUpdater({ home });

    expect(updater.install().status).toBe("running");
    // A real child process: wait for its exit, as the window would.
    await vi.waitFor(() => expect(updater.state().status).not.toBe("running"));

    expect(readFileSync(ran, "utf8")).toBe("");
    const state = updater.state();
    expect(state).toMatchObject({ status: "failed", exitCode: 1 });
    expect(state.status === "failed" && state.message).toContain("clean tree");
  });

  it("asks for one manual install when the launcher is missing", () => {
    const updater = createForkUpdater({ home: makeHome() });
    const state = updater.install();
    expect(state.status).toBe("failed");
    expect(state.status === "failed" && state.message).toContain("fork-update.sh --install");
  });

  it("reads the build the app was made from", () => {
    const resources = makeHome();
    expect(readForkBuild(resources)).toBeNull();
    writeFileSync(
      path.join(resources, "fork-build.json"),
      JSON.stringify({ id: "2026-11-30T015750Z", sha: "abc", builtAt: "2026-11-30T02:00:00Z" }),
    );
    expect(readForkBuild(resources)).toEqual({
      id: "2026-11-30T015750Z",
      sha: "abc",
      builtAt: "2026-11-30T02:00:00Z",
    });
  });
});

describe.skipIf(process.platform === "win32")("fork update background download", () => {
  it("runs the prefetch launcher once per build and reports the copy it left", async () => {
    const home = makeHome();
    const runs = path.join(home, "runs");
    const app = path.join(home, "fork-daemon", "prefetched", "Paseo.app");
    const ready = path.join(home, "fork-daemon", "prefetched", "ready.json");
    // Like `fork-update.sh --prefetch`: the app first, ready.json last.
    writeLauncher(
      home,
      "prefetch",
      [
        `echo run >> "${runs}"`,
        `mkdir -p "${app}"`,
        `printf '{"id":"b3","sha":"s3","builtAt":"2026-12-02T01:00:00Z","app":"${app}"}' > "${ready}"`,
      ].join("\n"),
    );
    const updater = createForkUpdater({ home });
    expect(updater.prefetchState()).toEqual({ run: { status: "idle" }, ready: null });

    expect(updater.prefetch("b3").run).toMatchObject({ status: "running", buildId: "b3" });
    await vi.waitFor(() => expect(updater.prefetchState().run.status).toBe("done"));
    expect(updater.prefetchState()).toEqual({
      run: { status: "done", buildId: "b3" },
      ready: { id: "b3", sha: "s3", builtAt: "2026-12-02T01:00:00Z" },
    });

    // The same build again does not run the launcher; Restart installs that copy.
    expect(updater.prefetch("b3").run.status).toBe("done");
    expect(readFileSync(runs, "utf8")).toBe("run\n");

    // A marker whose app is gone (an install took it) is not ready.
    rmSync(app, { recursive: true });
    expect(updater.prefetchState().ready).toBeNull();
  });

  it("shows why a download failed, and runs again on Retry", async () => {
    const home = makeHome();
    writeLauncher(home, "prefetch", `echo "Download is corrupt: sha256 abc"\nexit 1`);
    const updater = createForkUpdater({ home });

    updater.prefetch("b3");
    await vi.waitFor(() => expect(updater.prefetchState().run.status).toBe("failed"));
    const run = updater.prefetchState().run;
    expect(run).toMatchObject({ status: "failed", buildId: "b3", exitCode: 1 });
    expect(run.status === "failed" && run.message).toContain("Download is corrupt");

    expect(updater.prefetch("b3").run.status).toBe("running");
    await vi.waitFor(() => expect(updater.prefetchState().run.status).toBe("failed"));
  });

  it("is unavailable until a fork-update.sh run writes the prefetch launcher", () => {
    const home = makeHome();
    writeLauncher(home, "update", "exit 0");
    const updater = createForkUpdater({ home });
    expect(updater.prefetch("b3")).toEqual({ run: { status: "unavailable" }, ready: null });
  });

  // A Mac whose charger the test plugs in.
  function fakePower(onBattery: boolean) {
    const listeners: (() => void)[] = [];
    const power: ForkPowerSource & { plugIn(): void } = {
      onBattery: () => onBattery,
      onCharger: (listener) => listeners.push(listener),
      plugIn() {
        onBattery = false;
        for (const listener of listeners) listener();
      },
    };
    return power;
  }

  it("waits for the charger on battery, then downloads by itself", async () => {
    const home = makeHome();
    const runs = path.join(home, "runs");
    writeLauncher(home, "prefetch", `echo run >> "${runs}"`);
    const power = fakePower(true);
    const updater = chargerOnly(createForkUpdater({ home }), power);

    expect(updater.prefetch("b3").run).toEqual({ status: "waitingCharger", buildId: "b3" });
    expect(updater.prefetchState().run).toEqual({ status: "waitingCharger", buildId: "b3" });
    // A newer build while it waits replaces the one it waits for.
    expect(updater.prefetch("b4").run).toEqual({ status: "waitingCharger", buildId: "b4" });
    expect(existsSync(runs)).toBe(false);

    power.plugIn();
    await vi.waitFor(() => expect(updater.prefetchState().run.status).toBe("done"));
    expect(readFileSync(runs, "utf8")).toBe("run\n");
    expect(updater.prefetchState().run).toEqual({ status: "done", buildId: "b4" });
  });

  it("downloads at once on the charger, and never holds back Restart on battery", async () => {
    const home = makeHome();
    const installed = path.join(home, "installed");
    writeLauncher(home, "prefetch", "exit 0");
    writeLauncher(home, "update", `touch "${installed}"`);
    const charging = chargerOnly(createForkUpdater({ home }), fakePower(false));
    expect(charging.prefetch("b3").run).toMatchObject({ status: "running", buildId: "b3" });
    await vi.waitFor(() => expect(charging.prefetchState().run.status).toBe("done"));

    const battery = chargerOnly(createForkUpdater({ home }), fakePower(true));
    expect(battery.install().status).toBe("running");
    await vi.waitFor(() => expect(existsSync(installed)).toBe(true));
  });

  it("has nothing to wait for on battery without the prefetch launcher", () => {
    const home = makeHome();
    writeLauncher(home, "update", "exit 0");
    const updater = chargerOnly(createForkUpdater({ home }), fakePower(true));
    expect(updater.prefetch("b3").run).toEqual({ status: "unavailable" });
  });
});

describe("fork update mode", () => {
  const feedUrl =
    "https://github.com/Khang5687/paseo/releases/download/mac-updates/mac-updates.json";

  it("keeps the owner's launcher, and reads GitHub only on a Mac without one", () => {
    const home = makeHome();
    expect(chooseForkUpdateMode({ home, feedUrl })).toBe("github");
    expect(chooseForkUpdateMode({ home, feedUrl: null })).toBe("script");
    writeLauncher(home, "update", "exit 0");
    expect(chooseForkUpdateMode({ home, feedUrl })).toBe("script");
  });

  it("reads the feed URL from fork-build.json, https only", () => {
    const resources = makeHome();
    const write = (updates: unknown) =>
      writeFileSync(
        path.join(resources, "fork-build.json"),
        JSON.stringify({ id: "b1", sha: "s1", builtAt: "2026-12-01T00:00:00Z", updates }),
      );
    expect(readForkFeedUrl(resources)).toBeNull();
    write(feedUrl);
    expect(readForkFeedUrl(resources)).toBe(feedUrl);
    write("http://example.com/mac-updates.json");
    expect(readForkFeedUrl(resources)).toBeNull();
  });
});

// --- GitHub mode -------------------------------------------------------------------------------

interface Route {
  status: number;
  body: Buffer | string;
}

/** A stand-in for the `mac-updates` release: GET <path> answers from `routes`. */
async function startRelease(routes: Map<string, Route>): Promise<string> {
  const server = createServer((request, response) => {
    const route = routes.get(request.url ?? "");
    response.statusCode = route?.status ?? 404;
    response.end(route?.body ?? "Not Found");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/**
 * A Mac app tarball like fork-mac-app.mjs makes: Paseo.app at the top with fork-build.json
 * inside, and fork-smoke/ beside it. The app's Plugin Helper stands in for Electron run as Node:
 * it checks it was called like the real smoke launch and leaves `smoked` beside the driver.
 */
function makeAppTarball(
  root: string,
  sha: string,
  extra: { broken?: boolean; smoke?: "ok" | "fail" | "none" } = {},
) {
  const src = mkdtempSync(path.join(root, "src-"));
  const app = path.join(src, "Paseo.app");
  mkdirSync(path.join(app, "Contents", "Resources"), { recursive: true });
  mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(
    path.join(app, "Contents", "Resources", "fork-build.json"),
    JSON.stringify({ id: "b2", sha, builtAt: "2026-12-05T01:00:00Z" }),
  );
  writeFileSync(path.join(app, "Contents", "MacOS", "Paseo"), "binary");
  // The fake `open` below starts this app but never reports it started.
  if (extra.broken) writeFileSync(path.join(app, "Contents", "MacOS", "broken"), "");
  const helper = path.join(app, "Contents", "Frameworks", "Paseo Helper (Plugin).app");
  writeTool(
    path.join(helper, "Contents", "MacOS"),
    "Paseo Helper (Plugin)",
    [
      `[[ $ELECTRON_RUN_AS_NODE == 1 && $1 == */fork-smoke/smoke.cjs && $2 == --app && -d $3 ]] ||`,
      `  { echo "not called like the smoke launch: $*"; exit 2; }`,
      extra.smoke === "fail"
        ? `echo "Every built-in plugin must start in the packaged desktop daemon"; exit 1`
        : `touch "$(dirname "$1")/smoked"`,
    ].join("\n"),
  );
  const entries = ["Paseo.app"];
  if (extra.smoke !== "none") {
    mkdirSync(path.join(src, "fork-smoke"));
    writeFileSync(path.join(src, "fork-smoke", "smoke.cjs"), "");
    entries.push("fork-smoke");
  }
  const tarball = path.join(root, `app-${sha}.tgz`);
  spawnSync("tar", ["-czf", tarball, "-C", src, ...entries], { stdio: "ignore" });
  const body = readFileSync(tarball);
  return { body, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") };
}

function feedJson(input: { newSha: string; bytes: number; sha256: string }) {
  return JSON.stringify({
    version: 1,
    builds: [
      {
        id: "b2",
        sha: input.newSha,
        builtAt: "2026-12-05T01:00:00Z",
        changes: [{ pr: 270, title: "GitHub updates" }],
        phone: null,
        mac: { path: "Paseo-mac-arm64-b2.tgz", bytes: input.bytes, sha256: input.sha256 },
      },
      {
        id: "b1",
        sha: "old",
        builtAt: "2026-12-04T01:00:00Z",
        changes: [{ pr: 260, title: "Older" }],
        phone: null,
        mac: null,
      },
    ],
  });
}

function writeTool(dir: string, name: string, body: string): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/bash\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

// codesign on Linux: --verify passes, -dv prints ad-hoc flags. `fail` makes --verify fail.
function fakeCodesign(dir: string, mode: "ok" | "fail" | "hardened" = "ok"): string {
  return writeTool(
    dir,
    "codesign",
    [
      `if [[ $1 == --verify ]]; then`,
      mode === "fail" ? `  echo "code object is not signed at all" >&2; exit 1` : "  exit 0",
      "fi",
      mode === "hardened"
        ? `echo "CodeDirectory v=20500 flags=0x10002(adhoc,runtime)" >&2`
        : `echo "CodeDirectory v=20400 flags=0x2(adhoc)" >&2`,
    ].join("\n"),
  );
}

async function githubSetup(options: {
  feedStatus?: number;
  codesign?: "ok" | "fail" | "hardened";
  tarballSha?: string;
  feedSha256?: string;
  broken?: boolean;
  smoke?: "ok" | "fail" | "none";
  lowPriority?: string[];
  quit?: () => Promise<void>;
  bundlePath?: string;
}) {
  const home = makeHome();
  const tarball = makeAppTarball(home, options.tarballSha ?? "new", {
    broken: options.broken,
    smoke: options.smoke,
  });
  const routes = new Map<string, Route>([
    [
      "/mac-updates/mac-updates.json",
      {
        status: options.feedStatus ?? 200,
        body: feedJson({
          newSha: "new",
          bytes: tarball.bytes,
          sha256: options.feedSha256 ?? tarball.sha256,
        }),
      },
    ],
    ["/mac-updates/Paseo-mac-arm64-b2.tgz", { status: 200, body: tarball.body }],
  ]);
  const base = await startRelease(routes);
  const input: ForkGithubUpdaterInput = {
    home,
    feedUrl: `${base}/mac-updates/mac-updates.json`,
    build: { id: "b1", sha: "old", builtAt: "2026-12-04T01:00:00Z" },
    bundlePath: options.bundlePath ?? path.join(home, "Applications", "Paseo.app"),
    pid: process.pid,
    quit: options.quit ?? (async () => undefined),
    codesign: fakeCodesign(path.join(home, "bin"), options.codesign),
    lowPriority: options.lowPriority ?? [],
  };
  return { home, routes, input, updater: createForkGithubUpdater(input) };
}

describe.skipIf(process.platform === "win32")("fork update from GitHub", () => {
  it("answers like a build host: the newest Mac build and the changes since this one", async () => {
    const { updater } = await githubSetup({});
    expect(await updater.status()).toEqual({
      status: {
        feed: true,
        newest: { id: "b2", sha: "new", builtAt: "2026-12-05T01:00:00Z", path: null, bytes: null },
        updateAvailable: true,
        changes: [{ pr: 270, title: "GitHub updates" }],
        builds: [
          expect.objectContaining({ id: "b2", sha: "new" }),
          expect.objectContaining({ id: "b1", sha: "old" }),
        ],
      },
      failed: null,
    });
  });

  it("treats 404, 403, 429 and no network as no news and keeps the last answer", async () => {
    const { routes, updater, input } = await githubSetup({ feedStatus: 404 });
    expect(await updater.status()).toBeNull();

    const feed = routes.get("/mac-updates/mac-updates.json");
    if (!feed) throw new Error("no feed route");
    feed.status = 200;
    const first = await updater.status();
    expect(first?.status.newest?.id).toBe("b2");
    for (const status of [404, 403, 429]) {
      feed.status = status;
      expect(await updater.status()).toEqual(first);
    }

    const offline = createForkGithubUpdater({ ...input, feedUrl: "http://127.0.0.1:1/x.json" });
    expect(await offline.status()).toBeNull();
  });

  it("downloads, checks and unpacks the newest build, then marks it ready", async () => {
    const { home, updater } = await githubSetup({});
    await updater.status();
    expect(updater.prefetch("b2").run).toMatchObject({ status: "running", buildId: "b2" });
    await vi.waitFor(() => expect(updater.prefetchState().run.status).toBe("done"), {
      timeout: 10_000,
    });
    expect(updater.prefetchState().ready).toEqual({
      id: "b2",
      sha: "new",
      builtAt: "2026-12-05T01:00:00Z",
    });
    const prefetched = path.join(home, "fork-daemon", "prefetched");
    expect(existsSync(path.join(prefetched, "Paseo.app", "Contents", "MacOS", "Paseo"))).toBe(true);
    // The tarball is gone once unpacked.
    expect(existsSync(path.join(prefetched, "Paseo-mac-arm64-b2.tgz"))).toBe(false);
  });

  it("smoke-tests the download with its own app as Node, and unpacks and checks at low priority", async () => {
    const home = makeHome();
    const calls = path.join(home, "low-priority.log");
    const taskpolicy = writeTool(
      path.join(home, "bin"),
      "taskpolicy",
      `[[ $1 == -b ]] || exit 2\necho "$(basename "$2")" >> "${calls}"\nshift\nexec "$@"`,
    );
    const { home: setupHome, updater } = await githubSetup({ lowPriority: [taskpolicy, "-b"] });
    await updater.status();
    updater.prefetch("b2");
    await vi.waitFor(() => expect(updater.prefetchState().run.status).toBe("done"), {
      timeout: 10_000,
    });
    const smoked = path.join(setupHome, "fork-daemon", "prefetched", "fork-smoke", "smoked");
    expect(existsSync(smoked)).toBe(true);
    // The smoke launch runs at normal priority: it has a 60 s deadline.
    expect(readFileSync(calls, "utf8")).toBe("tar\ncodesign\ncodesign\n");
  });

  it.each([
    ["a sha256 that does not match", { feedSha256: "0".repeat(64) }, "sha256"],
    ["a failed signature check", { codesign: "fail" as const }, "not signed at all"],
    ["hardened runtime on an ad-hoc app", { codesign: "hardened" as const }, "hardened runtime"],
    ["an app from another build", { tarballSha: "other" }, "build other"],
    [
      "an app that fails its smoke launch",
      { smoke: "fail" as const },
      "smoke launch of the new app failed: Every built-in plugin must start",
    ],
    ["a build with no smoke launch", { smoke: "none" as const }, "no smoke launch"],
  ])("refuses %s and leaves nothing ready", async (_name, options, message) => {
    const { updater } = await githubSetup(options);
    await updater.status();
    updater.prefetch("b2");
    await vi.waitFor(() => expect(updater.prefetchState().run.status).toBe("failed"), {
      timeout: 10_000,
    });
    const run = updater.prefetchState().run;
    expect(run.status === "failed" && run.message).toContain(message);
    expect(updater.prefetchState().ready).toBeNull();
  });

  it("refuses Restart from a translocated or read-only app with a plain message", async () => {
    const translocated = await githubSetup({
      bundlePath: "/private/var/folders/x/AppTranslocation/ABC/d/Paseo.app",
    });
    await translocated.updater.status();
    const run = translocated.updater.install();
    expect(run.status === "failed" && run.message).toContain("Move Paseo to Applications first");

    const missing = await githubSetup({ bundlePath: "/nonexistent/Applications/Paseo.app" });
    await missing.updater.status();
    const second = missing.updater.install();
    expect(second.status === "failed" && second.message).toContain("cannot replace itself");
  });
});

describe.skipIf(process.platform !== "linux")("fork update swap script", () => {
  // Fakes for the Mac tools: `ditto` copies; `open` starts the app as a process whose command line
  // starts with the bundle path (like the real app), and, unless the app is marked broken,
  // reports it started the way the window does once its daemon is up.
  function fakeMacTools(home: string): NodeJS.ProcessEnv {
    const bin = path.join(home, "mac-bin");
    writeTool(bin, "ditto", `cp -R "$1" "$2"`);
    writeTool(
      bin,
      "open",
      [
        `echo "$1" >> "${path.join(home, "opened.log")}"`,
        `(exec -a "$1/Contents/MacOS/Paseo" sleep 30) >/dev/null 2>&1 &`,
        `if [[ ! -e $1/Contents/MacOS/broken ]]; then`,
        `  sha=$(sed -E 's/.*"sha":"([^"]+)".*/\\1/' "$1/Contents/Resources/fork-build.json")`,
        `  printf '{"sha":"%s"}' "$sha" > "${path.join(home, "fork-daemon", "launched.json")}"`,
        "fi",
      ].join("\n"),
    );
    return { ...process.env, PATH: `${bin}:${process.env.PATH}`, PASEO_FORK_LAUNCH_TIMEOUT: "2" };
  }

  function installOldApp(bundle: string): void {
    mkdirSync(path.join(bundle, "Contents", "Resources"), { recursive: true });
    writeFileSync(
      path.join(bundle, "Contents", "Resources", "fork-build.json"),
      JSON.stringify({ id: "b1", sha: "old", builtAt: "2026-12-04T01:00:00Z" }),
    );
  }

  const installedSha = (bundle: string) =>
    readForkBuild(path.join(bundle, "Contents", "Resources"))?.sha;
  const failedMarker = (home: string) => path.join(home, "fork-daemon", "update-failed.json");

  async function restart(options: { broken?: boolean; blocker?: boolean }) {
    // The window: a process that Restart's quit ends.
    const window = spawn("sleep", ["60"], { stdio: "ignore" });
    children.push(window);
    let quitCalls = 0;
    const quit = async () => {
      quitCalls += 1;
      window.kill("SIGTERM");
    };
    const setup = await githubSetup({ broken: options.broken, quit });
    const bundle = setup.input.bundlePath;
    installOldApp(bundle);
    if (options.blocker) {
      // Something else running from the bundle, like a CLI started from it.
      const blocker = spawn("bash", ["-c", `exec -a "${bundle}/Contents/MacOS/paseo" sleep 30`], {
        stdio: "ignore",
      });
      children.push(blocker);
    }
    const updater = createForkGithubUpdater({
      ...setup.input,
      pid: window.pid ?? 0,
      env: fakeMacTools(setup.home),
    });
    await updater.status();
    expect(updater.install().status).toBe("running");
    await vi.waitFor(() => expect(quitCalls).toBe(1), { timeout: 10_000 });
    return { home: setup.home, bundle, updater };
  }

  it("swaps in the new build and keeps the old one as Paseo.previous.app", async () => {
    const { home, bundle } = await restart({});
    const log = path.join(home, "fork-daemon", "update.log");
    await vi.waitFor(() => expect(readFileSync(log, "utf8")).toContain("started"), {
      timeout: 15_000,
    });
    expect(installedSha(bundle)).toBe("new");
    expect(installedSha(bundle.replace(/\.app$/, ".previous.app"))).toBe("old");
    // The script says "started" first and removes the folder after it.
    await vi.waitFor(
      () => expect(existsSync(path.join(home, "fork-daemon", "prefetched"))).toBe(false),
      { timeout: 10_000 },
    );
    expect(existsSync(failedMarker(home))).toBe(false);
  }, 30_000);

  it("goes back to the old app when the new one does not start, and says so", async () => {
    const { home, bundle, updater } = await restart({ broken: true });
    await vi.waitFor(() => expect(existsSync(failedMarker(home))).toBe(true), {
      timeout: 20_000,
    });
    // Opened twice: the new build, then the old one again.
    const opened = () => readFileSync(path.join(home, "opened.log"), "utf8").trim().split("\n");
    await vi.waitFor(() => expect(opened()).toHaveLength(2), { timeout: 10_000 });
    expect(installedSha(bundle)).toBe("old");
    expect(existsSync(bundle.replace(/\.app$/, ".previous.app"))).toBe(false);
    // The broken build's process was stopped; only the reopened old app runs from the bundle.
    const running = () =>
      spawnSync("pgrep", ["-f", `${bundle}/Contents/`], { encoding: "utf8" }).stdout.trim();
    await vi.waitFor(() => expect(running().split("\n")).toHaveLength(1), { timeout: 10_000 });
    expect((await updater.status())?.failed).toEqual({
      sha: "new",
      rolledBack: true,
      message: expect.stringContaining("went back to the previous build"),
    });
  }, 40_000);

  it("replaces nothing while another process runs from the bundle", async () => {
    const { home, bundle, updater } = await restart({ blocker: true });
    await vi.waitFor(() => expect(existsSync(failedMarker(home))).toBe(true), {
      timeout: 15_000,
    });
    expect(installedSha(bundle)).toBe("old");
    const failed = (await updater.status())?.failed;
    expect(failed).toMatchObject({ sha: "new", rolledBack: false });
    expect(failed?.message).toContain("still run from it");
  }, 30_000);
});
