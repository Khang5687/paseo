import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import { useDownloadStore } from "@/stores/download-store";
import {
  cancelForkDownload,
  refreshForkUpdates,
  startForkUpdate,
  syncPhoneDownload,
  useForkUpdatesStore,
} from "./store";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/desktop/electron/invoke", () => ({ invokeDesktopCommand: invoke }));
vi.mock("@/hooks/use-settings", () => ({
  getAppSettings: async () => ({ forkUpdatesAutoDownload: false }),
}));

const phone = vi.hoisted(() => ({
  apk: { start: vi.fn(), status: vi.fn(), removeExcept: vi.fn() },
  addSavedFile: vi.fn(),
  installPackageUri: vi.fn(),
}));
vi.mock("../../modules/paseo-apk-download", () => ({ apkDownloader: phone.apk }));
vi.mock("@/offline-files/saver", () => ({ addSavedFile: phone.addSavedFile }));
vi.mock("@/offline-files/store", () => ({
  getOfflineFile: async () => null,
  peekOfflineFiles: () => [],
  removeOfflineFiles: async () => undefined,
}));
vi.mock("@/offline-files/network", () => ({ isOnUnmeteredNetwork: async () => true }));
vi.mock("@/downloads/install-package", () => ({
  installPackageUri: phone.installPackageUri,
  installSavedPackage: vi.fn(),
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
  for (const mock of [...Object.values(phone.apk), phone.addSavedFile, phone.installPackageUri]) {
    mock.mockReset();
  }
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

const apkUrl =
  "https://github.com/Khang5687/paseo/releases/download/android-updates/Paseo-android-arm64-b2.apk";

function ownPhone(url: string | null) {
  const hostNewest = {
    ...newest,
    path: "/home/k/.paseo-fork-build/b2/Paseo-android-arm64.apk",
    bytes: 200,
    ...(url ? { url } : {}),
  };
  useForkUpdatesStore.setState({
    own: { platform: "android", build: { id: "b1", sha: "old", builtAt: "2026-12-04T01:00:00Z" } },
    source: { serverId: "omen", status: { ...github, newest: hostNewest } },
    download: { kind: "none" },
  });
}

function hostConnected(isConnected: boolean) {
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      omen: { client: { isConnected } } as unknown as (typeof state.sessions)[string],
    },
  }));
}

describe("the phone's update download", () => {
  beforeEach(() => {
    phone.apk.status.mockResolvedValue(null);
    phone.apk.removeExcept.mockResolvedValue(0);
    phone.installPackageUri.mockResolvedValue(undefined);
  });

  it("downloads a build on GitHub with Android's download manager and installs that file", async () => {
    ownPhone(apkUrl);
    const done = {
      state: "successful",
      downloaded: 200,
      total: 200,
      reason: 0,
      contentUri: "content://downloads/my_downloads/7",
    };
    phone.apk.status.mockResolvedValueOnce(null).mockResolvedValue(done);
    phone.apk.start.mockResolvedValue(7);

    await syncPhoneDownload({ asked: true });
    // A tap allows mobile data; the daemon connection carries nothing.
    expect(phone.apk.start).toHaveBeenCalledWith(
      apkUrl,
      "Paseo-android-arm64-b2.apk",
      expect.any(String),
      true,
    );
    expect(phone.addSavedFile).not.toHaveBeenCalled();
    expect(useForkUpdatesStore.getState().download).toEqual({ kind: "ready" });
    // Downloads of older builds go; this one stays.
    expect(phone.apk.removeExcept).toHaveBeenCalledWith(
      apkUrl,
      "/releases/download/android-updates/",
    );

    await startForkUpdate();
    expect(phone.installPackageUri).toHaveBeenCalledWith("content://downloads/my_downloads/7");
  });

  it("shows the update's progress on the card only, never in the download bar", async () => {
    ownPhone(null);
    hostConnected(true);
    let progress: (received: number, total: number) => void = () => undefined;
    const save = Promise.withResolvers<{ status: "saved" }>();
    phone.addSavedFile.mockImplementation(
      (input: { onProgress: (received: number, total: number) => void }) => {
        progress = input.onProgress;
        return save.promise;
      },
    );

    const sync = syncPhoneDownload({ asked: true });
    await vi.waitFor(() => expect(phone.addSavedFile).toHaveBeenCalledTimes(1));
    progress(80, 200);
    expect(useForkUpdatesStore.getState().download).toEqual({
      kind: "downloading",
      percent: 40,
      receivedBytes: 80,
      totalBytes: 200,
      // The daemon connection has no way to stop a transfer.
      cancellable: false,
    });
    expect(useDownloadStore.getState().activeDownloadId).toBe(null);
    save.resolve({ status: "saved" });
    await sync;
  });

  it("stops the download on Cancel and starts it again only on Download now", async () => {
    ownPhone(apkUrl);
    const running = {
      state: "running",
      downloaded: 50,
      total: 200,
      reason: 0,
      contentUri: null,
    };
    phone.apk.status.mockResolvedValueOnce(null).mockResolvedValue(running);
    phone.apk.start.mockResolvedValue(7);
    const sync = syncPhoneDownload({ asked: true });
    await vi.waitFor(() =>
      expect(useForkUpdatesStore.getState().download).toMatchObject({
        kind: "downloading",
        cancellable: true,
      }),
    );

    phone.apk.status.mockResolvedValue(null);
    await cancelForkDownload();
    await sync;
    // Only this build's download goes.
    expect(phone.apk.removeExcept).toHaveBeenLastCalledWith(null, apkUrl);
    expect(useForkUpdatesStore.getState().download).toEqual({ kind: "waitingTap" });

    // A refresh (app back on screen, a new feed read) does not start it again.
    await syncPhoneDownload({ asked: false });
    expect(phone.apk.start).toHaveBeenCalledTimes(1);
    expect(useForkUpdatesStore.getState().download).toEqual({ kind: "waitingTap" });

    // Download now does.
    phone.apk.status.mockResolvedValueOnce(null).mockResolvedValue({
      ...running,
      state: "successful",
      downloaded: 200,
      contentUri: "content://downloads/my_downloads/8",
    });
    await syncPhoneDownload({ asked: true });
    expect(phone.apk.start).toHaveBeenCalledTimes(2);
    expect(useForkUpdatesStore.getState().download).toEqual({ kind: "ready" });
  });

  it("picks up a download Android kept running after the app closed, without a tap", async () => {
    ownPhone(apkUrl);
    phone.apk.status
      .mockResolvedValueOnce({
        state: "running",
        downloaded: 100,
        total: 200,
        reason: 0,
        contentUri: null,
      })
      .mockResolvedValue({
        state: "failed",
        downloaded: 100,
        total: 200,
        reason: 1006,
        contentUri: null,
      });

    await syncPhoneDownload({ asked: false });
    expect(phone.apk.start).not.toHaveBeenCalled();
    expect(useForkUpdatesStore.getState().download).toEqual({
      kind: "failed",
      path: "/home/k/.paseo-fork-build/b2/Paseo-android-arm64.apk",
      failure: { kind: "noSpace" },
    });
  });

  it("waits for the host's reconnect before Try again downloads through the daemon", async () => {
    ownPhone(null);
    hostConnected(false);
    phone.addSavedFile.mockResolvedValue({ status: "saved" });
    vi.useFakeTimers();
    try {
      const sync = syncPhoneDownload({ asked: true });
      await vi.advanceTimersByTimeAsync(1_000);
      // Before the fix this read failed at once with "Transport not connected".
      expect(phone.addSavedFile).not.toHaveBeenCalled();
      hostConnected(true);
      await vi.advanceTimersByTimeAsync(250);
      await sync;
    } finally {
      vi.useRealTimers();
    }
    expect(phone.addSavedFile).toHaveBeenCalledTimes(1);
    expect(phone.apk.start).not.toHaveBeenCalled();
  });

  it("moves to a newer build's GitHub download while the older daemon download still runs", async () => {
    ownPhone(null);
    let oldProgress: (received: number, total: number) => void = () => undefined;
    const old = Promise.withResolvers<{ status: "saved" }>();
    phone.addSavedFile.mockImplementation(
      (input: { onProgress: (received: number, total: number) => void }) => {
        oldProgress = input.onProgress;
        return old.promise;
      },
    );
    hostConnected(true);
    const oldSync = syncPhoneDownload({ asked: true });
    await vi.waitFor(() => expect(phone.addSavedFile).toHaveBeenCalledTimes(1));
    oldProgress(50, 200);
    expect(useForkUpdatesStore.getState().download).toMatchObject({
      kind: "downloading",
      percent: 25,
    });

    // Build b3 lands, uploaded to GitHub.
    const b3Url = apkUrl.replace("b2", "b3");
    useForkUpdatesStore.setState({
      source: {
        serverId: "omen",
        status: {
          ...github,
          newest: {
            ...newest,
            id: "b3",
            path: "/home/k/.paseo-fork-build/b3/Paseo-android-arm64.apk",
            bytes: 300,
            url: b3Url,
          },
        },
      },
    });
    phone.apk.status.mockResolvedValueOnce(null).mockResolvedValue({
      state: "running",
      downloaded: 30,
      total: 300,
      reason: 0,
      contentUri: null,
    });
    phone.apk.start.mockResolvedValue(8);
    void syncPhoneDownload({ asked: true });
    // Before the fix this waited for b2's download to end.
    await vi.waitFor(() => expect(phone.apk.start).toHaveBeenCalledTimes(1));
    expect(phone.apk.start.mock.calls[0]?.[0]).toBe(b3Url);
    await vi.waitFor(() =>
      expect(useForkUpdatesStore.getState().download).toMatchObject({
        kind: "downloading",
        percent: 10,
      }),
    );

    // b2's download keeps going unseen and its end does not take the card back.
    oldProgress(150, 200);
    old.resolve({ status: "saved" });
    await oldSync;
    expect(useForkUpdatesStore.getState().download).toMatchObject({
      kind: "downloading",
      percent: 10,
    });

    // Let b3's reader stop.
    useForkUpdatesStore.setState({ source: null });
    await vi.waitFor(
      () => expect(useForkUpdatesStore.getState().download).toEqual({ kind: "none" }),
      { timeout: 3_000 },
    );
  });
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
