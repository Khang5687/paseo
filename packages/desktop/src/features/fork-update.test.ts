import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createForkUpdater, readForkBuild } from "./fork-update";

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

afterEach(() => {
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
});
