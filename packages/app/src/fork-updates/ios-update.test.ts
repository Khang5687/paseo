import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  oneof,
  property,
} from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSource,
  IOS_BUNDLE_ID as PUBLISHED_BUNDLE_ID,
  IOS_SOURCE_URL as PUBLISHED_SOURCE_URL,
  iosAssetName,
  makeVersion,
  whatsNew,
} from "../../../../scripts/fork-ios-publish.mjs";
import { useSessionStore } from "@/stores/session-store";
import {
  BARISTORE_PASEO_LINK,
  describeIosUpdate,
  forkBuildTime,
  IOS_BUNDLE_ID,
  IOS_SOURCE_URL,
  readIosSource,
} from "./ios-update";
import { describeForkBuilds, describeForkUpdateCard } from "./model";
import { refreshForkUpdates, useForkUpdatesStore } from "./store";

vi.mock("@/hooks/use-settings", () => ({ getAppSettings: async () => ({}) }));
vi.mock("./own-build", () => ({ readOwnForkBuild: vi.fn() }));
vi.mock("../../modules/paseo-apk-download", () => ({ apkDownloader: null }));
vi.mock("@/offline-files/saver", () => ({ addSavedFile: vi.fn() }));
vi.mock("@/offline-files/store", () => ({}));
vi.mock("@/offline-files/network", () => ({}));
vi.mock("@/downloads/install-package", () => ({}));

const INFO = {
  CFBundleShortVersionString: "0.22.4",
  CFBundleVersion: "22004999",
  MinimumOSVersion: "16.4",
};

/** The id of the build made `minute` minutes after noon; minutes past 59 roll the hour over. */
function buildId(minute: number): string {
  const time = new Date(Date.UTC(2026, 11, 26, 12, minute));
  return time.toISOString().replace(/:|\.\d+/g, "");
}

/** The build of that minute, with as many changes as the minute's last digit. */
function build(minute: number) {
  const changes = Array.from({ length: minute % 10 }, (_, index) => ({
    pr: minute * 10 + index,
    title: `fix(app): change ${index} of ${minute}`,
  }));
  return { id: buildId(minute), sha: `sha-${minute}`, builtAt: "2026-12-26T20:00:00Z", changes };
}

function ownBuild(minute: number) {
  const id = buildId(minute);
  return { id, sha: `sha-${minute}`, builtAt: forkBuildTime(id) ?? "" };
}

/** What scripts/fork-ios-publish.mjs puts on GitHub after publishing these builds, oldest first. */
function publishedSource(minutes: readonly number[]) {
  const keptAssets = minutes.slice(-2).map((minute) => iosAssetName(buildId(minute)));
  return minutes.reduce<unknown>((previous, minute) => {
    const { id, sha, builtAt, changes } = build(minute);
    const notes = whatsNew(changes);
    const version = makeVersion({ info: INFO, build: id, builtAt, notes, bytes: 1, sha256: "" });
    return buildSource({ previous, version, info: INFO, build: id, sha, keptAssets });
  }, null);
}

const BROKEN = {
  "no network": async () => Promise.reject(new TypeError("Network request failed")),
  "a server error": async () => Response.json(publishedSource([59]), { status: 500 }),
  "half a file": async () => new Response('{"name": "Paseo fork", "apps": ['),
  "nothing in it": async () => Response.json({}),
  "no commit": async () => {
    const source = publishedSource([59]) as { paseoFork: object };
    return Response.json({ ...source, paseoFork: { build: buildId(59) } });
  },
  "a build id without a time": async () => {
    const source = publishedSource([59]) as { paseoFork: object };
    return Response.json({ ...source, paseoFork: { build: "test-card", sha: "sha-59" } });
  },
  "a build it does not offer": async () => {
    const source = publishedSource([1]) as { paseoFork: object };
    return Response.json({ ...source, paseoFork: { build: buildId(59), sha: "sha-59" } });
  },
  "another app": async () => {
    const source = publishedSource([59]) as { apps: object[] };
    const apps = source.apps.map((app) => ({ ...app, bundleIdentifier: "sh.paseo" }));
    return Response.json({ ...source, apps });
  },
};

function hostListing(minutes: readonly number[], isConnected: boolean) {
  const builds = minutes.map(build);
  const status = { feed: true, newest: builds[0], updateAvailable: true, changes: [], builds };
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      omen: {
        client: { isConnected, getForkUpdateStatus: async () => status },
        serverInfo: { features: { forkUpdates: true } },
      } as unknown as (typeof state.sessions)[string],
    },
  }));
}

function runs(minute: number) {
  useForkUpdatesStore.setState({
    own: { platform: "ios", build: ownBuild(minute) },
    source: null,
    iosNews: { release: null, hostBuilds: [] },
  });
}

function shownCard() {
  const { own, source, download, install, prefetch } = useForkUpdatesStore.getState();
  if (!own) throw new Error("No fork build");
  const updateAvailable = source?.status.updateAvailable ?? false;
  return describeForkUpdateCard({
    platform: own.platform,
    updateAvailable,
    download,
    install,
    prefetch,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

const minute = integer({ min: 0, max: 40 });
const brokenSource = constantFrom(...(Object.keys(BROKEN) as (keyof typeof BROKEN)[]));

it("rule: the card shows exactly when a published build is newer than this app, whatever a host says", async () => {
  await assertProperty(
    asyncProperty(
      minute,
      array(oneof(minute, brokenSource), { minLength: 1, maxLength: 5 }),
      boolean(),
      async (own, answers, hostConnected) => {
        runs(own);
        // The host has a build that is on its way to GitHub.
        hostListing([50, own], hostConnected);
        let newest = own;
        for (const answer of answers) {
          const published = typeof answer === "number";
          const reply = published
            ? async () => Response.json(publishedSource([answer]))
            : BROKEN[answer];
          vi.stubGlobal("fetch", vi.fn(reply));
          await refreshForkUpdates();

          if (published) newest = Math.max(newest, answer);
          expect(shownCard()).toEqual(
            newest > own ? { kind: "iosAvailable", actions: ["whatsNew", "openBariStore"] } : null,
          );
          const shown = useForkUpdatesStore.getState().source?.status.newest;
          if (shown) expect(shown.id).toBe(buildId(newest));
        }
      },
    ),
  );
});

it("rule: What's new marks the builds after this app's, and a number of changes is said only when it is the real one", () => {
  // Builds 1 to 9, each with as many changes as its number.
  const place = integer({ min: 1, max: 9 });
  assertProperty(
    property(place, place, place, place, (own, newest, oldestOnHost, newestOnHost) => {
      const hostMinutes = Array.from({ length: 9 }, (_, index) => 9 - index).filter(
        (number) => number >= oldestOnHost && number <= newestOnHost,
      );
      const release = readIosSource(publishedSource([newest - 1, newest]));
      if (!release) throw new Error("The published source does not read back");
      const { status, partialChanges } = describeIosUpdate(
        ownBuild(own),
        release,
        hostMinutes.map(build),
      );

      const between = Array.from({ length: 9 }, (_, index) => index + 1).filter(
        (number) => number > own && number <= newest,
      );
      const real = between.reduce((sum, number) => sum + number, 0);
      if (!partialChanges) expect(status.changes).toHaveLength(real);
      expect(status.changes.length).toBeLessThanOrEqual(real);
      const hostHasBoth = [own, newest].every((number) => hostMinutes.includes(number));
      if (newest > own) expect(partialChanges).toBe(!hostHasBoth);

      const marked = describeForkBuilds(status, `sha-${own}`).filter((entry) => entry.isNew);
      const allowed = between.map(buildId);
      for (const entry of marked) expect(allowed).toContain(entry.id);
      if (newest > own) expect(marked[0]?.id).toBe(buildId(newest));
      // A build that is on the host but not on GitHub yet is not in the list.
      const last = buildId(Math.max(own, newest));
      expect(status.builds.filter((entry) => entry.id > last)).toEqual([]);
      if (hostHasBoth) expect(marked).toHaveLength(between.length);
      for (const entry of marked) {
        expect(entry.changes).toEqual(build(Number(entry.id.slice(13, 15))).changes);
        expect(entry.builtAt).toBe(forkBuildTime(entry.id));
      }
    }),
  );
});

describe("the Open BariStore link", () => {
  /** What BariStore takes from a link: `from_url` and `parse` of its baristore/links.py. */
  function readByBariStore(address: string) {
    const [scheme, rest] = address.split(/:(.*)/s);
    const command = decodeURIComponent(rest.replace(/^\/\//, ""));
    // Its shell split leaves words without these as they are.
    expect(command).not.toMatch(/['"\\#]/);
    const [program, verb, ...args] = command.split(" ");
    expect(args).toHaveLength(1);
    const [kind, ...encoded] = args[0].split(".");
    for (const part of encoded) expect(part).toMatch(/^[A-Za-z0-9_-]{1,4096}$/);
    const parts = encoded.map((part) => Buffer.from(part, "base64url").toString("utf8"));
    return { scheme, program, verb, kind, parts };
  }

  it("means Paseo's page of the source the build host publishes", () => {
    expect(readByBariStore(BARISTORE_PASEO_LINK)).toEqual({
      scheme: "ashell",
      program: "baristore",
      verb: "open",
      kind: "sourceapp",
      parts: [PUBLISHED_SOURCE_URL, PUBLISHED_BUNDLE_ID],
    });
    // The app checks the same source, and looks for the same app in it.
    expect([IOS_SOURCE_URL, IOS_BUNDLE_ID]).toEqual([PUBLISHED_SOURCE_URL, PUBLISHED_BUNDLE_ID]);
  });
});
