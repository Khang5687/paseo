import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  oneof,
  property,
  string,
  stringMatching,
} from "fast-check";
import { describe, expect, it } from "vitest";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import { selectActiveSidebarCallout } from "@/contexts/sidebar-callout-state";
import {
  describeForkBuilds,
  describeForkUpdateCard,
  describeForkUpdateFailure,
  forkDownloadProgress,
  forkUpdateCardDismissalKey,
  forkUpdateMenuMark,
  formatForkBuildLabel,
  formatOwnForkBuildLabel,
  formatForkDownloadedMb,
  macInstallAfterGithubCheck,
  nextMacStep,
  nextPhoneStep,
  phoneDownloadAfterSave,
  phoneDownloadFromSystem,
  pickForkUpdateSource,
  type DesktopForkPrefetch,
  type ForkUpdateInstall,
  type ForkUpdatePrefetch,
} from "./model";

function status(overrides: Partial<ForkUpdatesStatus>): ForkUpdatesStatus {
  return {
    feed: true,
    newest: null,
    updateAvailable: false,
    changes: [],
    builds: [],
    ...overrides,
  };
}

describe("fork update source", () => {
  it("takes the host that has the feed, not the first host", () => {
    const source = pickForkUpdateSource([
      { serverId: "mac", status: status({ feed: false }) },
      { serverId: "omen", status: status({ feed: true }) },
    ]);
    expect(source?.serverId).toBe("omen");
  });
});

describe("phone download step", () => {
  const base = {
    savedBytes: null,
    expectedBytes: 100,
    onUnmeteredNetwork: false,
    asked: false,
    autoDownload: true,
    failedBefore: false,
    cancelled: false,
  };

  it("waits for Wi-Fi on mobile data until the owner asks", () => {
    expect(nextPhoneStep(base)).toBe("waitWifi");
    expect(nextPhoneStep({ ...base, asked: true })).toBe("download");
    expect(nextPhoneStep({ ...base, onUnmeteredNetwork: true })).toBe("download");
  });

  it("is ready only with a whole copy", () => {
    expect(nextPhoneStep({ ...base, savedBytes: 100 })).toBe("ready");
    expect(nextPhoneStep({ ...base, savedBytes: 40, onUnmeteredNetwork: true })).toBe("download");
  });

  it("with automatic downloads off, downloads only on a tap, even on Wi-Fi", () => {
    const off = { ...base, autoDownload: false, onUnmeteredNetwork: true };
    expect(nextPhoneStep(off)).toBe("waitTap");
    expect(nextPhoneStep({ ...off, asked: true })).toBe("download");
    expect(nextPhoneStep({ ...off, savedBytes: 100 })).toBe("ready");
  });

  it("keeps a failed download failed until a tap, in both modes", () => {
    const failed = { ...base, failedBefore: true, onUnmeteredNetwork: true };
    expect(nextPhoneStep(failed)).toBe("keepFailed");
    expect(nextPhoneStep({ ...failed, autoDownload: false })).toBe("keepFailed");
    expect(nextPhoneStep({ ...failed, asked: true })).toBe("download");
  });

  it("waits for Download now after Cancel, even on Wi-Fi with automatic downloads on", () => {
    const cancelled = { ...base, cancelled: true, onUnmeteredNetwork: true };
    expect(nextPhoneStep(cancelled)).toBe("waitTap");
    expect(nextPhoneStep({ ...cancelled, asked: true })).toBe("download");
  });
});

describe("fork update card", () => {
  it("shows nothing when this app runs the newest build", () => {
    expect(
      describeForkUpdateCard({
        platform: "android",
        updateAvailable: false,
        download: { kind: "ready" },
        install: { kind: "idle" },
        prefetch: { kind: "none" },
      }),
    ).toBeNull();
  });

  it("gives the phone Update once downloaded, and Download now while it waits for Wi-Fi", () => {
    const card = (download: Parameters<typeof describeForkUpdateCard>[0]["download"]) =>
      describeForkUpdateCard({
        platform: "android",
        updateAvailable: true,
        download,
        install: { kind: "idle" },
        prefetch: { kind: "none" },
      });
    expect(card({ kind: "ready" })).toEqual({
      kind: "phoneReady",
      actions: ["whatsNew", "update"],
    });
    expect(card({ kind: "waitingWifi" })).toEqual({
      kind: "waitingWifi",
      actions: ["whatsNew", "downloadNow"],
    });
    expect(card({ kind: "waitingTap" })).toEqual({
      kind: "waitingTap",
      actions: ["whatsNew", "downloadNow"],
    });
    expect(card({ kind: "failed", path: "/a.apk", failure: { kind: "error" } })).toEqual({
      kind: "downloadFailed",
      failure: { kind: "error" },
      actions: ["whatsNew", "retry"],
    });
  });

  it("offers Cancel only for a download Android's download manager runs", () => {
    const card = (cancellable: boolean) =>
      describeForkUpdateCard({
        platform: "android",
        updateAvailable: true,
        download: {
          kind: "downloading",
          percent: 40,
          receivedBytes: 80,
          totalBytes: 200,
          cancellable,
        },
        install: { kind: "idle" },
        prefetch: { kind: "none" },
      });
    expect(card(true)).toEqual({ kind: "downloading", actions: ["whatsNew", "cancel"] });
    // A download over the daemon connection cannot be stopped.
    expect(card(false)).toEqual({ kind: "downloading", actions: ["whatsNew"] });
  });

  it("puts a ring on ☰ while the update downloads and a dot once it is ready", () => {
    const progress = forkDownloadProgress({ received: 141, total: 190, cancellable: true });
    expect(forkUpdateMenuMark({ updateAvailable: true, download: progress })).toEqual({
      kind: "ring",
      percent: 74,
    });
    expect(forkUpdateMenuMark({ updateAvailable: true, download: { kind: "ready" } })).toEqual({
      kind: "dot",
    });
    expect(forkUpdateMenuMark({ updateAvailable: true, download: { kind: "waitingTap" } })).toBe(
      null,
    );
    // Installed already: the copy left on the phone is no update.
    expect(forkUpdateMenuMark({ updateAvailable: false, download: { kind: "ready" } })).toBe(null);
  });

  it("counts the card's download in whole MB once the size is known", () => {
    // Decimal, like Android's download notification: the 161,611,279-byte APK reads 162 MB.
    const mb = 1_000_000;
    expect(formatForkDownloadedMb({ receivedBytes: 0, totalBytes: 161_611_279 })).toEqual({
      received: 0,
      total: 162,
    });
    expect(formatForkDownloadedMb({ receivedBytes: 141.4 * mb, totalBytes: 190 * mb })).toEqual({
      received: 141,
      total: 190,
    });
    expect(formatForkDownloadedMb({ receivedBytes: 5 * mb, totalBytes: 0 })).toBe(null);
  });

  it("keeps the raw download error off the phone's screen, and the size limit on it", () => {
    const raw = "ENOENT: no such file or directory, open '/home/k/.paseo-fork-build/x/app.apk'";
    const failed = phoneDownloadAfterSave({ status: "failed", error: raw }, "/x/app.apk");
    expect(failed).toEqual({ kind: "failed", path: "/x/app.apk", failure: { kind: "error" } });
    expect(phoneDownloadAfterSave({ status: "tooLarge", maxFileMb: 150 }, "/x/app.apk")).toEqual({
      kind: "failed",
      path: "/x/app.apk",
      failure: { kind: "tooLarge", maxFileMb: 150 },
    });
  });

  it("says the phone is full instead of 'Download failed' when storage ran out", () => {
    const full = { kind: "failed", path: "/x/app.apk", failure: { kind: "noSpace" } };
    expect(
      phoneDownloadAfterSave(
        { status: "failed", error: "Failed to write: No space left on device" },
        "/x/app.apk",
      ),
    ).toEqual(full);
    expect(
      phoneDownloadFromSystem(
        { state: "failed", downloaded: 0, total: 100, reason: 1006, contentUri: null },
        { path: "/x/app.apk", expectedBytes: 100 },
      ),
    ).toEqual(full);
  });

  describe("from Android's download manager", () => {
    const read = (
      download: Partial<Parameters<typeof phoneDownloadFromSystem>[0]>,
      expectedBytes: number | null = 200,
    ) =>
      phoneDownloadFromSystem(
        { state: "running", downloaded: 0, total: -1, reason: 0, contentUri: null, ...download },
        { path: "/x/app.apk", expectedBytes },
      );

    it("is ready only when the finished file has the feed's size", () => {
      const done = {
        state: "successful",
        contentUri: "content://downloads/my_downloads/7",
      } as const;
      expect(read({ ...done, downloaded: 200, total: 200 })).toEqual({ kind: "ready" });
      expect(read({ ...done, downloaded: 150, total: 150 })).toEqual({
        kind: "failed",
        path: "/x/app.apk",
        failure: { kind: "error" },
      });
    });

    it("keeps showing progress through a lost network, and uses the feed's size before the server's", () => {
      expect(read({ state: "pending" })).toMatchObject({ kind: "downloading", percent: 0 });
      expect(read({ downloaded: 50 })).toEqual({
        kind: "downloading",
        percent: 25,
        receivedBytes: 50,
        totalBytes: 200,
        cancellable: true,
      });
      // PAUSED_WAITING_FOR_NETWORK: the system resumes it when the network comes back.
      expect(read({ state: "paused", reason: 2, downloaded: 100, total: 200 })).toMatchObject({
        kind: "downloading",
        percent: 50,
      });
      expect(read({ downloaded: 200, total: 200 })).toMatchObject({
        kind: "downloading",
        percent: 99,
      });
    });

    it("offers the tap again when a download it started by itself waits for Wi-Fi", () => {
      // PAUSED_QUEUED_FOR_WIFI
      expect(read({ state: "paused", reason: 3, downloaded: 10 })).toEqual({ kind: "waitingWifi" });
    });

    it("says Download failed for any other system error", () => {
      // ERROR_HTTP_DATA_ERROR
      expect(read({ state: "failed", reason: 1004 })).toEqual({
        kind: "failed",
        path: "/x/app.apk",
        failure: { kind: "error" },
      });
    });
  });

  it("gives the Mac Restart, and keeps it after a run that stopped", () => {
    const card = (install: Parameters<typeof describeForkUpdateCard>[0]["install"]) =>
      describeForkUpdateCard({
        platform: "mac",
        updateAvailable: true,
        download: { kind: "none" },
        install,
        prefetch: { kind: "none" },
      });
    expect(card({ kind: "idle" })?.actions).toEqual(["whatsNew", "restart"]);
    expect(card({ kind: "running" })).toEqual({ kind: "installing", actions: [] });
    expect(card({ kind: "failed", message: "dirty tree", logPath: "/p/update.log" })).toEqual({
      kind: "installFailed",
      message: "dirty tree",
      logPath: "/p/update.log",
      actions: ["whatsNew", "restart"],
    });
  });

  it("offers no Restart for a GitHub build that did not start, even with a ready copy", () => {
    expect(
      describeForkUpdateCard({
        platform: "mac",
        updateAvailable: true,
        download: { kind: "none" },
        install: { kind: "rolledBack" },
        prefetch: { kind: "ready" },
      }),
    ).toEqual({ kind: "rolledBack", actions: ["whatsNew"] });
  });

  it("says Downloading on the Mac until its copy is ready, and keeps Restart when it fails", () => {
    const card = (prefetch: ForkUpdatePrefetch) =>
      describeForkUpdateCard({
        platform: "mac",
        updateAvailable: true,
        download: { kind: "none" },
        install: { kind: "idle" },
        prefetch,
      });
    expect(card({ kind: "downloading" })).toEqual({
      kind: "macDownloading",
      actions: ["whatsNew"],
    });
    expect(card({ kind: "ready" })?.actions).toEqual(["whatsNew", "restart"]);
    expect(card({ kind: "failed", message: "ssh: timed out", logPath: "/p/prefetch.log" })).toEqual(
      {
        kind: "macDownloadFailed",
        message: "ssh: timed out",
        logPath: "/p/prefetch.log",
        actions: ["retry", "restart"],
      },
    );
  });

  it("says the Mac update waits for the charger and keeps Restart", () => {
    expect(
      describeForkUpdateCard({
        platform: "mac",
        updateAvailable: true,
        download: { kind: "none" },
        install: { kind: "idle" },
        prefetch: { kind: "waitingCharger" },
      }),
    ).toEqual({ kind: "macWaitingCharger", actions: ["whatsNew", "restart"] });
  });
});

// What git, curl and ssh write when the Mac has no network.
const noNetwork = constantFrom(
  "fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com",
  "ssh: Could not resolve hostname omen: nodename nor servname provided, or not known",
  "ssh: connect to host omen port 22: Network is unreachable",
  "ssh: connect to host 100.64.0.1 port 22: Operation timed out",
  "curl: (28) Failed to connect to github.com port 443: Connection timed out",
);
const logLine = stringMatching(/^[a-z][\w ./:'-]{0,300}[a-z]$/);
const emptyLines = stringMatching(/^(\n[ \t]{0,3}){1,4}$/);

const machineError = oneof(
  constantFrom(
    "ENOENT: no such file or directory, open '/home/k/.paseo-fork-build/x/app.apk'",
    "java.net.SocketTimeoutException: failed to connect to /100.70.63.86 (port 6767)",
    "ENOSPC: write failed",
  ),
  string({ minLength: 12, maxLength: 60 }),
);

it("rule: a download that failed says so in the app's own words, never the machine's", () => {
  assertProperty(
    property(machineError, integer({ min: 1, max: 900 }), (error, maxFileMb) => {
      const shown = (result: Parameters<typeof phoneDownloadAfterSave>[0]) => {
        const card = describeForkUpdateCard({
          platform: "android",
          updateAvailable: true,
          download: phoneDownloadAfterSave(result, "/x/app.apk"),
          install: { kind: "idle" },
          prefetch: { kind: "none" },
        });
        return card?.kind === "downloadFailed" ? card : null;
      };

      const failed = shown({ status: "failed", error });
      expect(["error", "noSpace"]).toContain(failed?.failure.kind);
      expect(failed?.actions).toContain("retry");
      expect(Object.values({ ...failed, ...failed?.failure })).not.toContain(error);
      expect(shown({ status: "tooLarge", maxFileMb })?.failure).toEqual({
        kind: "tooLarge",
        maxFileMb,
      });
    }),
  );
});

it("rule: a failed Mac update says the last thing its log says, and says so when the Mac is offline", () => {
  assertProperty(
    property(array(logLine, { maxLength: 3 }), noNetwork, emptyLines, (lines, offline, empty) => {
      // git and the script itself may still say something after the failure, and a log ends with a
      // line break or a few.
      for (const [log, isOffline] of [
        [[...lines, offline], true],
        [[offline, ...lines], true],
        [lines, false],
      ] as const) {
        const last = log.at(-1);
        if (last === undefined) continue;
        const card = describeForkUpdateCard({
          platform: "mac",
          updateAvailable: true,
          download: { kind: "none" },
          install: { kind: "failed", message: log.join("\n") + empty },
          prefetch: { kind: "none" },
        });
        const message = card?.kind === "installFailed" ? card.message : "";
        const { reason, offline: saysOffline } = describeForkUpdateFailure(message);
        expect(saysOffline).toBe(isOffline);
        // A short line whole, a long one as far as the card has room.
        expect(reason?.length).toBeLessThanOrEqual(200);
        expect(last.startsWith(reason?.replace(/…$/, "") || "nothing")).toBe(true);
        if (last.length <= 200) expect(reason).toBe(last);
      }
    }),
  );
});

describe("why an update stopped", () => {
  it("shows the offline text and the last log line for a network failure", () => {
    const line =
      "fatal: unable to access 'https://github.com/Khang5687/paseo.git/': Could not resolve host: github.com";
    expect(describeForkUpdateFailure(`fetching\n${line}\n\n`)).toEqual({
      reason: line,
      offline: true,
    });
  });

  it("shows only the last line for another failure, trimmed", () => {
    expect(describeForkUpdateFailure("starting\nerror: dirty tree\n")).toEqual({
      reason: "error: dirty tree",
      offline: false,
    });
    const long = describeForkUpdateFailure("x".repeat(500));
    expect(long.reason).toHaveLength(200);
    expect(describeForkUpdateFailure("  \n")).toEqual({ reason: null, offline: false });
  });

  it("carries the log tail on both Mac failure cards", () => {
    const install = describeForkUpdateCard({
      platform: "mac",
      updateAvailable: true,
      download: { kind: "none" },
      install: { kind: "failed", message: "a\nb" },
      prefetch: { kind: "none" },
    });
    expect(install).toMatchObject({ kind: "installFailed", message: "a\nb" });
  });
});

describe("closing an error card", () => {
  const macCard = (install: ForkUpdateInstall, prefetch: ForkUpdatePrefetch = { kind: "none" }) => {
    const card = describeForkUpdateCard({
      platform: "mac",
      updateAvailable: true,
      download: { kind: "none" },
      install,
      prefetch,
    });
    if (!card) throw new Error("expected a card");
    return card;
  };
  const shows = (closed: ReadonlySet<string>, dismissalKey: string | null) =>
    selectActiveSidebarCallout({
      callouts: [
        {
          id: "fork-update",
          title: "",
          dismissalKey: dismissalKey ?? undefined,
          order: 1,
          priority: 300,
          token: 1,
        },
      ],
      dismissedKeys: closed,
      dismissalStorageLoaded: true,
    }) !== null;

  it("hides it until a newer build or another failure, and never closes the ready card", () => {
    const stopped = macCard({ kind: "failed", message: "smoke launch failed" });
    const closed = new Set([forkUpdateCardDismissalKey(stopped, "b1") ?? ""]);

    const again = macCard({ kind: "failed", message: "smoke launch failed at 10:02" });
    expect(shows(closed, forkUpdateCardDismissalKey(again, "b1"))).toBe(false);
    expect(shows(closed, forkUpdateCardDismissalKey(again, "b2"))).toBe(true);
    const downloadFailed = macCard({ kind: "idle" }, { kind: "failed", message: "ssh" });
    expect(shows(closed, forkUpdateCardDismissalKey(downloadFailed, "b1"))).toBe(true);
    expect(shows(closed, forkUpdateCardDismissalKey(macCard({ kind: "rolledBack" }), "b1"))).toBe(
      true,
    );

    expect(forkUpdateCardDismissalKey(macCard({ kind: "idle" }), "b1")).toBeNull();
    expect(forkUpdateCardDismissalKey(macCard({ kind: "running" }), "b1")).toBeNull();
  });

  it("shows a Restart that stops again after its earlier stop was closed", () => {
    const tapped = (startedAt: string) =>
      macCard({ kind: "failed", message: "smoke launch failed", startedAt });
    const closed = new Set([
      forkUpdateCardDismissalKey(tapped("2026-12-08T10:00:00Z"), "b1") ?? "",
    ]);
    expect(shows(closed, forkUpdateCardDismissalKey(tapped("2026-12-08T10:00:00Z"), "b1"))).toBe(
      false,
    );
    expect(shows(closed, forkUpdateCardDismissalKey(tapped("2026-12-08T10:05:00Z"), "b1"))).toBe(
      true,
    );
  });

  it("tells the phone's too-large download apart from a failed one", () => {
    const phoneCard = (failure: { kind: "error" } | { kind: "tooLarge"; maxFileMb: number }) => {
      const card = describeForkUpdateCard({
        platform: "android",
        updateAvailable: true,
        download: { kind: "failed", path: "/a.apk", failure },
        install: { kind: "idle" },
        prefetch: { kind: "none" },
      });
      if (!card) throw new Error("expected a card");
      return card;
    };
    const closed = new Set([forkUpdateCardDismissalKey(phoneCard({ kind: "error" }), "b1") ?? ""]);
    expect(shows(closed, forkUpdateCardDismissalKey(phoneCard({ kind: "error" }), "b1"))).toBe(
      false,
    );
    const tooLarge = phoneCard({ kind: "tooLarge", maxFileMb: 500 });
    expect(shows(closed, forkUpdateCardDismissalKey(tooLarge, "b1"))).toBe(true);
  });
});

describe("Mac background download step", () => {
  // b3 is the newest Mac build; b4 changed only tests, so the Mac app it built is the same.
  const builds = [
    { id: "b4", sha: "s4", builtAt: "2026-11-30T04:00:00Z", changes: [] },
    { id: "b3", sha: "s3", builtAt: "2026-11-30T03:00:00Z", changes: [] },
    { id: "b2", sha: "s2", builtAt: "2026-11-30T02:00:00Z", changes: [] },
  ];
  const newest = { id: "b3", sha: "s3", builtAt: builds[1].builtAt, path: null, bytes: null };
  const behind = status({ builds, newest, updateAvailable: true });
  const step = (desktop: DesktopForkPrefetch, retry = false, autoDownload = true) =>
    nextMacStep({ status: behind, desktop, retry, autoDownload });

  it("starts the download once for a new build and follows it", () => {
    expect(step({ run: { status: "idle" }, ready: null })).toEqual({
      prefetch: { kind: "downloading" },
      start: true,
    });
    expect(step({ run: { status: "running", buildId: "b3" }, ready: null })).toEqual({
      prefetch: { kind: "downloading" },
      start: false,
    });
  });

  it("is ready with a copy of the newest build or a later one, not an older one", () => {
    const idle = { status: "idle" } as const;
    expect(step({ run: idle, ready: { sha: "s3" } }).prefetch).toEqual({ kind: "ready" });
    expect(step({ run: idle, ready: { sha: "s4" } }).prefetch).toEqual({ kind: "ready" });
    expect(step({ run: idle, ready: { sha: "s2" } })).toEqual({
      prefetch: { kind: "downloading" },
      start: true,
    });
  });

  it("waits for Retry after a failed download of this build, and retries an older build's", () => {
    const failed = (buildId: string): DesktopForkPrefetch => ({
      run: { status: "failed", buildId, message: "Download is corrupt" },
      ready: null,
    });
    expect(step(failed("b3"))).toEqual({
      prefetch: { kind: "failed", message: "Download is corrupt" },
      start: false,
    });
    expect(step(failed("b3"), true).start).toBe(true);
    expect(step(failed("b2")).start).toBe(true);
  });

  it("leaves Restart to do it all on a Mac without the download launcher, or with no update", () => {
    expect(step({ run: { status: "unavailable" }, ready: null })).toEqual({
      prefetch: { kind: "none" },
      start: false,
    });
    expect(
      nextMacStep({
        status: status({ builds, newest, updateAvailable: false }),
        desktop: { run: { status: "idle" }, ready: null },
        retry: false,
        autoDownload: true,
      }),
    ).toEqual({ prefetch: { kind: "none" }, start: false });
  });

  it("with automatic downloads off, starts only on Retry and still shows a ready copy", () => {
    const idle = { status: "idle" } as const;
    expect(step({ run: idle, ready: null }, false, false)).toEqual({
      prefetch: { kind: "none" },
      start: false,
    });
    expect(step({ run: idle, ready: null }, true, false).start).toBe(true);
    expect(step({ run: idle, ready: { sha: "s3" } }, false, false).prefetch).toEqual({
      kind: "ready",
    });
  });

  it("waits for the charger with the newest build, and asks again for a newer one", () => {
    expect(step({ run: { status: "waitingCharger", buildId: "b3" }, ready: null })).toEqual({
      prefetch: { kind: "waitingCharger" },
      start: false,
    });
    expect(step({ run: { status: "waitingCharger", buildId: "b2" }, ready: null }).start).toBe(
      true,
    );
  });
});

describe("What's new builds", () => {
  const change = (pr: number) => ({ pr, title: `PR ${pr}` });
  const builds = [
    { id: "b4", sha: "s4", builtAt: "2026-11-30T04:00:00Z", changes: [change(4)] }, // tests only
    { id: "b3", sha: "s3", builtAt: "2026-11-30T03:00:00Z", changes: [change(3)] },
    { id: "b2", sha: "s2", builtAt: "2026-11-30T02:00:00Z", changes: [change(2)] },
    { id: "b1", sha: "s1", builtAt: "2026-11-30T01:00:00Z", changes: [change(1)] },
  ];
  const newest = { id: "b3", sha: "s3", builtAt: builds[1].builtAt, path: null, bytes: null };

  it("marks the update's builds and this device's build", () => {
    const entries = describeForkBuilds(status({ builds, newest, updateAvailable: true }), "s1");
    expect(entries.map((entry) => [entry.id, entry.isNew, entry.isYours])).toEqual([
      ["b4", false, false],
      ["b3", true, false],
      ["b2", true, false],
      ["b1", false, true],
    ]);
  });

  it("marks nothing new when this device is current", () => {
    const entries = describeForkBuilds(status({ builds, newest, updateAvailable: false }), "s3");
    expect(entries.some((entry) => entry.isNew)).toBe(false);
  });
});

describe("build label", () => {
  it("reads as day and 24-hour time", () => {
    const label = formatForkBuildLabel("2026-11-30T08:56:00Z", "en-US");
    expect(label).toMatch(/^Nov 30 · \d{2}:56$/);
  });

  it("gives this device's build the time it came out, not the time the app was made", () => {
    const own = { id: "b1", sha: "s1", builtAt: "2026-12-29T08:08:00Z" };
    const builds = [{ id: "b1", sha: "s1", builtAt: "2026-12-29T13:46:59Z", changes: [] }];
    expect(formatOwnForkBuildLabel(own, status({ builds }), "en-US")).toBe(
      formatForkBuildLabel(builds[0].builtAt, "en-US"),
    );
  });

  it("keeps this device's own time when the feed is away or does not have the build", () => {
    const own = { id: "b0", sha: "s0-longer-than-nine", builtAt: "2026-12-29T08:08:00Z" };
    const builds = [{ id: "b1", sha: "s1", builtAt: "2026-12-29T13:46:59Z", changes: [] }];
    const made = formatForkBuildLabel(own.builtAt, "en-US");
    expect(formatOwnForkBuildLabel(own, null, "en-US")).toBe(made);
    expect(formatOwnForkBuildLabel(own, status({ builds }), "en-US")).toBe(made);
    expect(formatOwnForkBuildLabel({ ...own, builtAt: null }, null, "en-US")).toBe("s0-longer");
  });
});

describe("Mac Restart after a GitHub feed check", () => {
  const rolledBack = { sha: "s3", rolledBack: true, message: "did not start" };

  it("stops offering the build that did not start, and offers the next one", () => {
    expect(
      macInstallAfterGithubCheck({
        failed: rolledBack,
        newestSha: "s3",
        current: { kind: "idle" },
      }),
    ).toEqual({ kind: "rolledBack" });
    expect(
      macInstallAfterGithubCheck({
        failed: rolledBack,
        newestSha: "s4",
        current: { kind: "rolledBack" },
      }),
    ).toEqual({ kind: "idle" });
  });

  it("shows why a swap stopped before replacing anything, without hiding a running Restart", () => {
    const stopped = { sha: "s3", rolledBack: false, message: "processes 123 still run from it" };
    expect(
      macInstallAfterGithubCheck({ failed: stopped, newestSha: "s3", current: { kind: "idle" } }),
    ).toEqual({ kind: "failed", message: "processes 123 still run from it" });
    expect(
      macInstallAfterGithubCheck({
        failed: stopped,
        newestSha: "s3",
        current: { kind: "running" },
      }),
    ).toEqual({ kind: "running" });
    expect(
      macInstallAfterGithubCheck({ failed: null, newestSha: "s3", current: { kind: "idle" } }),
    ).toEqual({ kind: "idle" });
  });
});
