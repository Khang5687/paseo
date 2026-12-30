import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { wsRoutePatternForPort } from "../support/helpers/daemon-port";
import {
  addConnectedHostAndReload,
  openHostWorkspaceFromSidebar,
  waitForConnectedHost,
} from "../support/helpers/hosts";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { seedWorkspace } from "../support/helpers/seed-client";
import { stripServerInfoFeaturesFromText } from "../support/helpers/server-features";

// A sound on another host plays while it arrives: it starts at once, jumps, and passes the size a
// panel reads whole. WAV needs no codec and no encoder, and the browser's player reads it in parts
// like a video.

const MB = 1024 * 1024;
const BIG = "long-talk.wav";
const SMALL = "note.wav";
const BYTES_PER_SECOND = 44_100 * 4;

/** Silence of `size` bytes; the zeros take no room on disk. */
async function writeWav(target: string, size: number): Promise<void> {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(size - 8, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(44_100, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(size - 44, 40);
  const handle = await open(target, "w");
  try {
    await handle.write(header);
    await handle.truncate(size);
  } finally {
    await handle.close();
  }
}

/** Counts what the host sends the page, and can make it an older host. */
async function watchHost(page: Page, host: IsolatedHostDaemon, options: { old: boolean }) {
  const removed = new Set(options.old ? (["fileRangeReads"] as const) : []);
  let received = 0;
  await page.routeWebSocket(wsRoutePatternForPort(String(host.port)), (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      received += message.length;
      const text = typeof message === "string" ? message : null;
      browser.send(stripServerInfoFeaturesFromText(text, removed) ?? message);
    });
  });
  return { receivedMb: () => received / MB };
}

async function openFileFromChat(page: Page, host: IsolatedHostDaemon, file: string) {
  const workspace = await seedWorkspace({ repoPrefix: "media-stream-", port: host.port });
  await writeWav(path.join(workspace.repoPath, BIG), 150 * MB);
  await writeWav(path.join(workspace.repoPath, SMALL), MB);
  await workspace.client.createAgent({
    provider: "mock",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: "Recordings",
    modeId: "load-test",
    model: "e2e-fast-stream",
    initialPrompt: "Where are the recordings?",
    featureValues: { mockAssistantResponse: `They are \`${BIG}\` and \`${SMALL}\`.` },
  });
  await page.goto("/");
  await addConnectedHostAndReload(page, {
    serverId: host.serverId,
    label: "Mac box",
    port: host.port,
    primaryLabel: "Omen box",
  });
  await waitForConnectedHost(page, {
    serverId: host.serverId,
    endpoint: `localhost:${host.port}`,
  });
  await openHostWorkspaceFromSidebar(page, {
    serverId: host.serverId,
    workspaceId: workspace.workspaceId,
  });
  await page.setViewportSize({ width: 360, height: 792 });
  const link = page.getByText(file, { exact: true });
  await expect(link).toBeVisible({ timeout: 60_000 });
  await link.click();
  return workspace;
}

const currentTime = (player: Locator) =>
  player.evaluate((element: HTMLMediaElement) => element.currentTime);

test.describe("Media from another host", () => {
  test.describe.configure({ timeout: 180_000 });
  let host: IsolatedHostDaemon;

  test.beforeEach(async () => {
    host = await startIsolatedHostDaemon(
      `srv_mac_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    );
  });
  test.afterEach(async () => host.close());

  test("a 150 MB sound plays at once, jumps, and brings only what is heard", async ({ page }) => {
    const traffic = await watchHost(page, host, { old: false });
    const workspace = await openFileFromChat(page, host, BIG);
    try {
      const player = page.getByTestId("audio-file-preview");
      await expect(player).toBeVisible({ timeout: 30_000 });
      await player.evaluate((element: HTMLMediaElement) => element.play());
      await expect.poll(() => currentTime(player)).toBeGreaterThan(0.5);

      const middle = (75 * MB) / BYTES_PER_SECOND;
      await player.evaluate((element: HTMLMediaElement, time) => {
        element.currentTime = time;
      }, middle);
      await expect.poll(() => currentTime(player)).toBeGreaterThan(middle + 0.5);
      expect(traffic.receivedMb()).toBeLessThan(75);
      await page.screenshot({ path: test.info().outputPath("media-streaming.png") });

      // The address holds a key, works only in this page, and ends with the player.
      const url = await player.evaluate((element: HTMLMediaElement) => element.src);
      expect(new URL(url).pathname).toMatch(/^\/__paseo_media__\/[0-9a-f]{32}\/media\.wav$/);
      const ask = (from: Page) =>
        from.evaluate(async (address) => {
          const response = await fetch(address, { headers: { range: "bytes=0-3" } });
          return { status: response.status, start: (await response.text()).slice(0, 4) };
        }, url);
      expect(await ask(page)).toEqual({ status: 206, start: "RIFF" });
      const otherTab = await page.context().newPage();
      await otherTab.goto("/");
      expect((await ask(otherTab)).status).toBe(404);
      await otherTab.close();

      await page.getByTestId("sheet-header-close-pill").getByRole("button").click();
      await expect(player).toBeHidden();
      expect((await ask(page)).status).toBe(404);
    } finally {
      await workspace.cleanup();
    }
  });

  test("a sound goes on from the same moment when its connection drops", async ({ page }) => {
    const workspace = await openFileFromChat(page, host, BIG);
    try {
      const player = page.getByTestId("audio-file-preview");
      await expect(player).toBeVisible({ timeout: 30_000 });
      const middle = (75 * MB) / BYTES_PER_SECOND;
      await player.evaluate(async (element: HTMLMediaElement, time) => {
        await element.play();
        element.currentTime = time;
      }, middle);
      await expect.poll(() => currentTime(player)).toBeGreaterThan(middle + 0.5);
      await host.restart();
      // Past everything the player had when the host went away.
      const later = middle + 300;
      await player.evaluate((element: HTMLMediaElement, time) => {
        element.currentTime = time;
      }, later);
      await expect
        .poll(() => currentTime(player), { timeout: 60_000 })
        .toBeGreaterThan(later + 0.5);
    } finally {
      await workspace.cleanup();
    }
  });

  test("an older host sends a small sound whole and offers a big one for download", async ({
    page,
  }) => {
    await watchHost(page, host, { old: true });
    const workspace = await openFileFromChat(page, host, BIG);
    try {
      await expect(page.getByTestId("file-card")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("sheet-header-close-pill").getByRole("button").click();
      await page.getByText(SMALL, { exact: true }).click();
      const player = page.getByTestId("audio-file-preview");
      await expect(player).toHaveAttribute("src", /^blob:/, { timeout: 30_000 });
      await player.evaluate((element: HTMLMediaElement) => element.play());
      await expect.poll(() => currentTime(player)).toBeGreaterThan(0.5);
    } finally {
      await workspace.cleanup();
    }
  });
});
