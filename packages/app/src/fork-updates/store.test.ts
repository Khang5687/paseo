import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  oneof,
  option,
  record as recordOf,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import { useDownloadStore } from "@/stores/download-store";
import {
  cancelForkDownload,
  loadOwnForkBuild,
  refreshForkUpdates,
  startForkUpdate,
  stockDesktopUpdaterAllowed,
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
const readOwnForkBuild = vi.hoisted(() => vi.fn());
vi.mock("./own-build", () => ({ readOwnForkBuild }));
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

/** What the host says when the app asks: its feed, nothing yet, an error, or that it has no feed. */
function hostAnswers(
  host: "answers" | "away" | "error" | "none",
  status: ForkUpdatesStatus | undefined,
) {
  const getForkUpdateStatus = async () => {
    if (host === "error") throw new Error("Transport not connected");
    if (host === "none") return { ...github, feed: false, newest: null, updateAvailable: false };
    return status;
  };
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      omen: {
        client: { isConnected: host !== "away", getForkUpdateStatus },
        serverInfo: { features: { forkUpdates: true } },
      } as unknown as (typeof state.sessions)[string],
    },
  }));
}

interface Download {
  received: number;
  total: number;
  onProgress?: (received: number, total: number) => void;
  finish?: () => void;
}

/** Android's download manager and the daemon connection, each with the downloads it runs. */
function phoneDownloads() {
  const system = new Map<string, Download>();
  const overConnection = new Map<string, Download>();
  phone.apk.removeExcept.mockResolvedValue(0);
  phone.apk.status.mockImplementation(async (url: string) => {
    const download = system.get(url);
    if (!download) return null;
    const done = download.received === download.total;
    return {
      state: done ? "successful" : "running",
      downloaded: download.received,
      total: download.total,
      reason: 0,
      contentUri: done ? "content://downloads/my_downloads/7" : null,
    };
  });
  phone.addSavedFile.mockImplementation(
    ({ path, onProgress }: { path: string; onProgress: Download["onProgress"] }) =>
      new Promise((resolve) => {
        const finish = () => resolve({ status: "saved" });
        overConnection.set(path, { received: 0, total: 0, onProgress, finish });
      }),
  );
  return { system, overConnection };
}

/** A build this phone lacks lands on the host, with or without a copy on GitHub. */
function buildLands(id: string, bytes: number, onGithub: boolean) {
  const path = `/home/k/.paseo-fork-build/${id}/Paseo-android-arm64.apk`;
  const url = apkUrl.replace("b2", id);
  const build = { ...newest, id, path, bytes, ...(onGithub ? { url } : {}) };
  useForkUpdatesStore.setState({
    source: { serverId: "omen", status: { ...github, newest: build } },
  });
  return { path, url, bytes };
}

it("rule: a build on GitHub comes through Android's downloader, which starts it once and goes on while the app is closed", async () => {
  vi.useFakeTimers();
  hostConnected(true);
  let builds = 10;
  try {
    await assertProperty(
      asyncProperty(
        option(integer({ min: 0, max: 3 })),
        array(recordOf({ tap: boolean(), quarters: integer({ min: 0, max: 2 }) }), {
          maxLength: 5,
        }),
        async (beforeRestart, later) => {
          const { system } = phoneDownloads();
          phone.apk.start.mockReset();
          phone.addSavedFile.mockClear();
          ownPhone(null);
          const { url } = buildLands(`b${(builds += 1)}`, 400, true);
          phone.apk.start.mockImplementation(async (started: string) => {
            system.set(started, { received: 0, total: 400 });
            return 7;
          });
          // The app was closed while this build's download ran, or it never started.
          if (beforeRestart !== null)
            system.set(url, { received: beforeRestart * 100, total: 400 });

          const syncs = [syncPhoneDownload({ asked: true })];
          await vi.advanceTimersByTimeAsync(0);
          for (const { tap, quarters } of later) {
            const download = system.get(url);
            if (download) download.received = Math.min(400, download.received + quarters * 100);
            syncs.push(syncPhoneDownload({ asked: tap }));
            await vi.advanceTimersByTimeAsync(1_000);
          }
          const download = system.get(url);
          if (download) download.received = 400;
          await vi.advanceTimersByTimeAsync(1_000);

          expect(phone.addSavedFile).not.toHaveBeenCalled();
          expect(phone.apk.start).toHaveBeenCalledTimes(beforeRestart === null ? 1 : 0);
          expect(useForkUpdatesStore.getState().download).toEqual({ kind: "ready" });
          await Promise.all(syncs);
        },
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("rule: a running or finished download and its card survive every return to the app, whatever the host answers", async () => {
  vi.useFakeTimers();
  let builds = 5_000;
  const answer = constantFrom(
    "answers" as const,
    "away" as const,
    "error" as const,
    "none" as const,
  );
  try {
    await assertProperty(
      asyncProperty(
        boolean(),
        array(recordOf({ host: answer, quarters: integer({ min: 0, max: 2 }) }), {
          minLength: 1,
          maxLength: 6,
        }),
        async (relaunched, returns) => {
          const { system } = phoneDownloads();
          // Android forgets a removed download, as the real one does.
          phone.apk.removeExcept.mockImplementation(async (keep: string | null) => {
            for (const url of system.keys()) if (url !== keep) system.delete(url);
            return 0;
          });
          ownPhone(null);
          const { url } = buildLands(`b${(builds += 1)}`, 400, true);
          const known = useForkUpdatesStore.getState().source;
          system.set(url, { received: 0, total: 400 });
          const syncs: Promise<void>[] = [];
          if (relaunched) useForkUpdatesStore.setState({ source: null });
          else syncs.push(syncPhoneDownload({ asked: false }));
          await vi.advanceTimersByTimeAsync(1_000);

          for (const { host, quarters } of returns) {
            const download = system.get(url);
            if (download) download.received = Math.min(400, download.received + quarters * 100);
            hostAnswers(host, known?.status);
            // Settings › About asks for a sync too, also before any host answered.
            syncs.push(refreshForkUpdates(), syncPhoneDownload({ asked: false }));
            await vi.advanceTimersByTimeAsync(1_000);

            expect(system.has(url)).toBe(true);
            const { source, download: card } = useForkUpdatesStore.getState();
            if (relaunched && !source) continue;
            expect(source?.status.updateAvailable).toBe(true);
            expect(card.kind).toBe(system.get(url)?.received === 400 ? "ready" : "downloading");
          }
          const download = system.get(url);
          if (download) download.received = 400;
          await vi.advanceTimersByTimeAsync(1_000);
          await Promise.all(syncs);
        },
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("removes every update APK once a host says this phone runs the newest build", async () => {
  ownPhone(apkUrl);
  phone.apk.removeExcept.mockResolvedValue(1);
  hostAnswers("answers", { ...github, updateAvailable: false, changes: [] });
  await refreshForkUpdates();
  expect(phone.apk.removeExcept).toHaveBeenCalledWith(null, "/releases/download/android-updates/");
  expect(useForkUpdatesStore.getState().download).toEqual({ kind: "none" });
});

it("rule: the update card is always about the newest build, however slowly older ones still download", async () => {
  vi.useFakeTimers();
  hostConnected(true);
  let builds = 1_000;
  const which = integer({ min: 0, max: 4 });
  const step = oneof(
    recordOf({ kind: constant("lands" as const), onGithub: boolean() }),
    recordOf({ kind: constant("moves" as const), which, part: constantFrom(0.25, 0.5, 0.75) }),
    recordOf({ kind: constant("ends" as const), which }),
  );
  try {
    await assertProperty(
      asyncProperty(array(step, { minLength: 1, maxLength: 10 }), async (steps) => {
        const { system, overConnection } = phoneDownloads();
        phone.apk.start.mockImplementation(async (url: string) => {
          system.set(url, { received: 0, total: sizes.get(url) ?? 0 });
          return 7;
        });
        ownPhone(null);
        const landed: ReturnType<typeof buildLands>[] = [];
        const sizes = new Map<string, number>();
        const ended = new Set<object>();
        const syncs: Promise<void>[] = [];
        const move = (build: (typeof landed)[number], received: number) => {
          const download = system.get(build.url) ?? overConnection.get(build.path);
          if (!download || ended.has(build)) return;
          download.received = received;
          download.onProgress?.(received, build.bytes);
          if (received < build.bytes) return;
          ended.add(build);
          download.finish?.();
        };
        for (const one of steps) {
          const build = one.kind === "lands" ? undefined : landed[one.which % landed.length];
          if (one.kind === "lands") {
            builds += 1;
            const fresh = buildLands(`b${builds}`, 400 * (landed.length + 1), one.onGithub);
            landed.push(fresh);
            sizes.set(fresh.url, fresh.bytes);
            syncs.push(syncPhoneDownload({ asked: true }));
          } else if (build) {
            move(build, one.kind === "ends" ? build.bytes : build.bytes * one.part);
          }
          await vi.advanceTimersByTimeAsync(1_000);

          const card = useForkUpdatesStore.getState().download;
          const shown = landed.at(-1);
          if (card.kind === "downloading") expect(card.totalBytes).toBe(shown?.bytes);
          expect(card.kind === "ready").toBe(shown !== undefined && ended.has(shown));
        }
        // Nothing of this phone goes on in the next one.
        for (const build of landed) move(build, build.bytes);
        useForkUpdatesStore.setState({ source: null });
        await vi.advanceTimersByTimeAsync(2_000);
        await Promise.all(syncs);
      }),
    );
  } finally {
    vi.useRealTimers();
  }
});

it("rule: upstream's own updater stays off until the app knows it is no fork build", async () => {
  const build = recordOf({
    platform: constantFrom("mac" as const, "android" as const),
    build: recordOf({ id: constantFrom("b1", "b2"), sha: constant("old"), builtAt: constant("") }),
  });
  await assertProperty(
    asyncProperty(option(build), boolean(), async (own, readable) => {
      useForkUpdatesStore.setState({ own: null, ownLoaded: false });
      const allowed = () => stockDesktopUpdaterAllowed(useForkUpdatesStore.getState());
      const answer = Promise.withResolvers<typeof own>();
      readOwnForkBuild.mockReturnValue(answer.promise);
      const loading = loadOwnForkBuild();
      expect(allowed()).toBe(false);
      if (readable) answer.resolve(own);
      else answer.reject(new Error("no build file"));
      await loading;
      expect(allowed()).toBe(!readable || own === null);
    }),
  );
});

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
