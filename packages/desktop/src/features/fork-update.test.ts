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

// Stands in for the launcher fork-update.sh writes: records that it ran, then exits.
function writeUpdater(home: string, body: string): void {
  const updater = path.join(home, "fork-daemon", "update");
  mkdirSync(path.dirname(updater), { recursive: true });
  writeFileSync(updater, `#!/bin/sh\n${body}\n`);
  chmodSync(updater, 0o755);
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("fork update Restart", () => {
  it("runs the update launcher, and shows why when it stops without restarting the window", async () => {
    const home = makeHome();
    const ran = path.join(home, "ran");
    writeUpdater(
      home,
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
