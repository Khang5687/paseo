import { describe, expect, it } from "vitest";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import {
  describeForkBuilds,
  describeForkUpdateCard,
  formatForkBuildLabel,
  nextPhoneStep,
  pickForkUpdateSource,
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
  const base = { savedBytes: null, expectedBytes: 100, onUnmeteredNetwork: false, asked: false };

  it("waits for Wi-Fi on mobile data until the owner asks", () => {
    expect(nextPhoneStep(base)).toBe("waitWifi");
    expect(nextPhoneStep({ ...base, asked: true })).toBe("download");
    expect(nextPhoneStep({ ...base, onUnmeteredNetwork: true })).toBe("download");
  });

  it("is ready only with a whole copy", () => {
    expect(nextPhoneStep({ ...base, savedBytes: 100 })).toBe("ready");
    expect(nextPhoneStep({ ...base, savedBytes: 40, onUnmeteredNetwork: true })).toBe("download");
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
      });
    expect(card({ kind: "ready" })).toEqual({
      kind: "phoneReady",
      actions: ["whatsNew", "update"],
    });
    expect(card({ kind: "waitingWifi" })).toEqual({
      kind: "waitingWifi",
      actions: ["whatsNew", "downloadNow"],
    });
  });

  it("gives the Mac Restart, and keeps it after a run that stopped", () => {
    const card = (install: Parameters<typeof describeForkUpdateCard>[0]["install"]) =>
      describeForkUpdateCard({
        platform: "mac",
        updateAvailable: true,
        download: { kind: "none" },
        install,
      });
    expect(card({ kind: "idle" })?.actions).toEqual(["whatsNew", "restart"]);
    expect(card({ kind: "running" })).toEqual({ kind: "installing", actions: [] });
    expect(card({ kind: "failed", message: "dirty tree" })).toMatchObject({
      kind: "installFailed",
      message: "dirty tree",
      actions: ["whatsNew", "restart"],
    });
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
});
