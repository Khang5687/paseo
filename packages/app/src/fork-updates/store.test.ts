import { afterEach, describe, expect, it, vi } from "vitest";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import { refreshForkUpdates, startForkUpdate, useForkUpdatesStore } from "./store";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/desktop/electron/invoke", () => ({ invokeDesktopCommand: invoke }));
vi.mock("@/hooks/use-settings", () => ({
  getAppSettings: async () => ({ forkUpdatesAutoDownload: false }),
}));

const newest = { id: "b2", sha: "new", builtAt: "2026-12-05T01:00:00Z", path: null, bytes: null };
const github: ForkUpdatesStatus = {
  feed: true,
  newest,
  updateAvailable: true,
  changes: [{ pr: 270, title: "GitHub updates" }],
  builds: [],
};

function desktop(answers: Record<string, unknown>) {
  invoke.mockImplementation(async (command: string) => {
    if (command in answers) return answers[command];
    throw new Error(`Unknown desktop command: ${command}`);
  });
}

const commands = () => invoke.mock.calls.map(([command]) => command as string);

function ownMac() {
  useForkUpdatesStore.setState({
    own: { platform: "mac", build: { id: "b1", sha: "old", builtAt: "2026-12-04T01:00:00Z" } },
    source: null,
    install: { kind: "idle" },
    prefetch: { kind: "none" },
  });
}

afterEach(() => {
  invoke.mockReset();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("fork updates on a Mac that reaches no build host", () => {
  it("reads the GitHub feed through the desktop app", async () => {
    ownMac();
    desktop({
      get_fork_github_status: { status: github, failed: null },
      get_fork_prefetch_state: { run: { status: "idle" }, ready: null },
    });
    await refreshForkUpdates();
    expect(useForkUpdatesStore.getState().source).toEqual({ serverId: null, status: github });
    expect(useForkUpdatesStore.getState().install).toEqual({ kind: "idle" });
  });

  it("keeps the build host's feed on the owner's Mac and never asks for GitHub", async () => {
    ownMac();
    const hostStatus = { ...github, newest: { ...newest, id: "b3" } };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        omen: {
          client: { isConnected: true, getForkUpdateStatus: async () => hostStatus },
          serverInfo: { features: { forkUpdates: true } },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    desktop({ get_fork_prefetch_state: { run: { status: "unavailable" }, ready: null } });
    await refreshForkUpdates();
    expect(useForkUpdatesStore.getState().source?.serverId).toBe("omen");
    expect(commands()).not.toContain("get_fork_github_status");
  });

  it("does not offer or download a build that did not start until a newer one lands", async () => {
    ownMac();
    desktop({
      get_fork_github_status: {
        status: github,
        failed: { sha: "new", rolledBack: true, message: "did not start" },
      },
      get_fork_prefetch_state: { run: { status: "idle" }, ready: null },
      prefetch_fork_update: { run: { status: "running", buildId: "b2" }, ready: null },
      install_fork_update: { status: "running" },
    });
    await refreshForkUpdates();
    expect(useForkUpdatesStore.getState().install).toEqual({ kind: "rolledBack" });
    await startForkUpdate();
    expect(commands()).not.toContain("install_fork_update");
    expect(commands()).not.toContain("prefetch_fork_update");
  });
});
