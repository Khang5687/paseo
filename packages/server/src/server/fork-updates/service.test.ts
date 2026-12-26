import { utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { createPushNotifications, type PushPayload } from "../push/index.js";
import { parseForkFeed, resolveForkUpdate, type ForkFeed, type ForkFeedBuild } from "./feed.js";
import { ForkUpdatesService, formatForkBuildLabel } from "./service.js";

function createLogger(): pino.Logger {
  const logger = {
    child: () => logger,
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  return logger as unknown as pino.Logger;
}

function build(
  id: string,
  options: { phone: boolean; mac: boolean; prs: number[] },
): ForkFeedBuild {
  return {
    id,
    sha: `sha-${id}`,
    builtAt: "2026-11-30T01:56:00Z",
    changes: options.prs.map((pr) => ({ pr, title: `PR ${pr}` })),
    phone: options.phone
      ? { path: `/builds/${id}/Paseo-android-arm64.apk`, bytes: 9, sha256: "x" }
      : null,
    mac: options.mac ? { path: `/builds/${id}/Paseo-mac-arm64.tgz` } : null,
  };
}

// Newest first, as the build writes it: b3 changed the app, b2 only tests, b1 the app.
const FEED: ForkFeed = {
  version: 1,
  builds: [
    build("b4", { phone: false, mac: false, prs: [250] }),
    build("b3", { phone: true, mac: true, prs: [245, 246] }),
    build("b2", { phone: false, mac: false, prs: [243, 244] }),
    build("b1", { phone: true, mac: true, prs: [240] }),
  ],
};

describe("which build an app should run", () => {
  test("a test-only build after the app's build offers no update", () => {
    const resolution = resolveForkUpdate(FEED, { platform: "android", sha: "sha-b3" });
    expect(resolution.updateAvailable).toBe(false);
    expect(resolution.newest?.id).toBe("b3");
    expect(resolution.changes).toEqual([]);
  });

  test("an app on an older build is offered the newest app build with every change since", () => {
    const resolution = resolveForkUpdate(FEED, { platform: "mac", sha: "sha-b1" });
    expect(resolution.updateAvailable).toBe(true);
    expect(resolution.newest?.id).toBe("b3");
    // b4 changed no app, so its PR is not part of this update.
    expect(resolution.changes.map((change) => change.pr)).toEqual([245, 246, 243, 244]);
  });

  test("an app whose build the feed no longer has gets every change the feed still has", () => {
    const resolution = resolveForkUpdate(FEED, { platform: "android", sha: "unknown" });
    expect(resolution.updateAvailable).toBe(true);
    expect(resolution.changes.map((change) => change.pr)).toEqual([245, 246, 243, 244, 240]);
  });

  test("a feed without the expected shape is refused", () => {
    expect(() => parseForkFeed(JSON.stringify({ version: 2, builds: [] }))).toThrow();
    expect(parseForkFeed(JSON.stringify(FEED)).builds).toHaveLength(4);
  });

  test("the build label reads like the build list", () => {
    expect(formatForkBuildLabel("2026-11-30T01:56:00Z", "Asia/Bangkok")).toBe("Nov 30 · 08:56");
  });
});

describe("update pushes", () => {
  let home: string;
  let feedPath: string;
  let sent: { tokens: string[]; payload: PushPayload }[];

  beforeEach(() => {
    home = createTempDirSync("fork-updates-", { cleanup: "manual" });
    feedPath = path.join(home, "updates.json");
    sent = [];
  });

  afterEach(() => {
    removeTempDirSync(home);
  });

  function writeFeed(builds: ForkFeedBuild[], mtime: number): void {
    writeFileSync(feedPath, JSON.stringify({ version: 1, builds }));
    // The service notices a new feed by its modified time.
    const date = new Date(mtime);
    utimesSync(feedPath, date, date);
  }

  function createService(): ForkUpdatesService {
    const logger = createLogger();
    // The real push service with its delivery seam, so the payload is what a phone receives.
    const push = createPushNotifications({
      logger,
      filePath: path.join(home, "push-tokens.json"),
      deliver: async (tokens, payload) => {
        sent.push({ tokens, payload });
      },
    });
    return new ForkUpdatesService({
      feedPath,
      statePath: path.join(home, "fork-updates.json"),
      serverId: "srv_omen",
      sendPush: (tokens, payload) => push.sendToTokens(tokens, payload),
      logger,
    });
  }

  test("a phone is told about each new app build once, and not about a test-only build", async () => {
    writeFeed([build("b1", { phone: true, mac: true, prs: [240] })], 1_000_000);
    const service = createService();
    await service.status({ platform: "android", sha: "sha-b1", pushToken: "phone-token" });

    writeFeed(
      [
        build("b2", { phone: false, mac: false, prs: [243] }),
        build("b1", { phone: true, mac: true, prs: [240] }),
      ],
      2_000_000,
    );
    await service.poll();
    expect(sent).toEqual([]);

    writeFeed(
      [
        build("b3", { phone: true, mac: true, prs: [245, 246] }),
        build("b2", { phone: false, mac: false, prs: [243] }),
        build("b1", { phone: true, mac: true, prs: [240] }),
      ],
      3_000_000,
    );
    await service.poll();
    expect(sent).toHaveLength(1);
    expect(sent[0].tokens).toEqual(["phone-token"]);
    expect(sent[0].payload.title).toBe("Paseo update ready");
    expect(sent[0].payload.body).toMatch(/^Build .+ · 3 changes\. Tap to update\.$/);
    expect(sent[0].payload.data).toEqual({ serverId: "srv_omen", forkUpdate: "b3" });

    // The host restarts: the phone it told is remembered, so b3 is not pushed again.
    const restarted = createService();
    writeFeed(
      [
        build("b4", { phone: false, mac: false, prs: [250] }),
        build("b3", { phone: true, mac: true, prs: [245, 246] }),
        build("b2", { phone: false, mac: false, prs: [243] }),
        build("b1", { phone: true, mac: true, prs: [240] }),
      ],
      4_000_000,
    );
    await restarted.poll();
    expect(sent).toHaveLength(1);
  });

  test("a phone that already saw the update in the app gets no push for it", async () => {
    writeFeed(
      [
        build("b2", { phone: true, mac: true, prs: [241] }),
        build("b1", { phone: true, mac: true, prs: [240] }),
      ],
      1_000_000,
    );
    const service = createService();
    const status = await service.status({
      platform: "android",
      sha: "sha-b1",
      pushToken: "phone-token",
    });
    expect(status.updateAvailable).toBe(true);
    writeFeed(
      [
        build("b3", { phone: false, mac: false, prs: [242] }),
        build("b2", { phone: true, mac: true, prs: [241] }),
        build("b1", { phone: true, mac: true, prs: [240] }),
      ],
      2_000_000,
    );
    await service.poll();
    expect(sent).toEqual([]);
  });

  test("a host with no feed says so", async () => {
    const service = createService();
    expect(await service.status({ platform: "mac", sha: "sha-b1" })).toEqual({
      feed: false,
      newest: null,
      updateAvailable: false,
      changes: [],
      builds: [],
    });
  });
});
