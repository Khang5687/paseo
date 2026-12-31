// Throwaway: drives the chatbridge plugin's send card with a fake sender and takes its pictures.
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, isolatedHostTest as test, type Page } from "../support/fixtures";
import type { IsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { keepStorageOnNextLoad, replaceHostsAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { getServerId } from "../support/helpers/server-id";
import {
  openAgentChat,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import { withInstalledPreparedPlugins } from "../support/helpers/plugin-fixture";

const PORT = 47930 + Number(process.env.TEST_WORKER_INDEX ?? 0);
const FIXTURES = path.resolve(__dirname, "../fixtures");
process.env.CHATBRIDGE_APPROVE_PORT = String(PORT);
process.env.CHATBRIDGE_BIN = path.join(FIXTURES, "fake-chat.mjs");

// Noon for the page and the host, whatever the hour of this run: at night a send for a finished job waits.
const AHEAD = 12 - new Date().getUTCHours();
process.env.TZ = `Etc/GMT${AHEAD > 0 ? "-" : "+"}${Math.abs(AHEAD)}`;
test.use({ timezoneId: process.env.TZ });

// The owner's phone: 1080x2376 at 3x.
const PHONE = { width: 360, height: 792 };
const PHONE_KEYBOARD = { width: 360, height: 492 };
const SCREENS = {
  phone: PHONE,
  "ipad-tall": { width: 820, height: 1180 },
  "ipad-wide": { width: 1180, height: 820 },
  mac: { width: 1440, height: 900 },
};
const LONG = `${"Hi Jordan, the crates left the dock this morning and they should be with you before Friday. ".repeat(14)}\n\nThanks, Ken`;

let files: string;
let fake: string;

test.describe.configure({ mode: "parallel", timeout: 720_000 });

test.beforeEach(async () => {
  files = await mkdtemp(path.join(tmpdir(), "send-card-files-"));
  fake = process.env.FAKE_CHAT_DIR!;
  await writeFile(path.join(fake, "sent.jsonl"), "");
  await mode("ok");
  await writeFile(path.join(files, "price-list-december.pdf"), Buffer.alloc(284_000, 1));
  await writeFile(
    path.join(files, "packing-notes.md"),
    "# Packing notes\n\nThe exact words of this file.\n",
  );
  await writeFile(
    path.join(
      files,
      "a-very-long-file-name-that-nobody-should-ever-give-to-a-real-invoice-2026.xlsx",
    ),
    Buffer.alloc(1_900_000, 2),
  );
});

test.beforeAll(async () => {
  process.env.FAKE_CHAT_DIR = await mkdtemp(path.join(tmpdir(), "fake-chat-"));
  await writeFile(path.join(process.env.FAKE_CHAT_DIR, "mode"), "ok");
  await chmod(process.env.CHATBRIDGE_BIN!, 0o755);
});

const mode = (name: string) => writeFile(path.join(fake, "mode"), name);
const sent = async () =>
  (await readFile(path.join(fake, "sent.jsonl"), "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

async function post(route: string, body: object) {
  const res = await fetch(`http://127.0.0.1:${PORT}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ v: "mail" in body ? 5 : "messages" in body ? 4 : 2, ...body }),
  });
  const json = await res.json();
  expect(res.ok, JSON.stringify(json)).toBe(true);
  return json;
}

interface Words {
  text: string;
  images?: string[];
  files?: string[];
  later?: string[];
}

function askSet(agentId: string | null, messages: Words[], over: object = {}) {
  const { text: _text, images: _images, files: _files, ...rest } = askBody(agentId, over);
  return post("/send", {
    ...rest,
    messages: messages.map((m) => ({ images: [], files: [], later: [], ...m })),
  });
}

function ask(agentId: string | null, over: object = {}) {
  const { text, images, files: own } = askBody(agentId, over);
  return askSet(agentId, [{ text, images, files: own }], over);
}

function askBody(agentId: string | null, over: object) {
  return {
    platform: "wa",
    ref: "15551234567@s.whatsapp.net",
    chat_id: "15551234567@s.whatsapp.net",
    chat_name: "Jordan Lee",
    profile: "personal",
    agent_id: agentId,
    at: null as number | null,
    job: null as object | null,
    text: "Hi Jordan, the crates left this morning. See you Friday!",
    images: [] as string[],
    files: [] as string[],
    ...over,
  };
}

async function shoot(page: Page, name: string, focus?: string, before?: () => Promise<unknown>) {
  const dir = path.resolve(__dirname, "../../test-results/pictures");
  await mkdir(dir, { recursive: true });
  if (focus) await expect(page.getByTestId(focus).first()).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(1300);
    await before?.();
    await page.screenshot({ path: path.join(dir, `${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function shootEverywhere(page: Page, name: string, focus?: string) {
  for (const [screen, size] of Object.entries(SCREENS)) {
    await page.setViewportSize(size);
    await shoot(page, `${name}-${screen}`, focus);
  }
  await page.setViewportSize(PHONE);
}

/** A real PNG with something to see in it. */
async function picture(page: Page, name: string, hue: number): Promise<string> {
  const data = await page.evaluate((h) => {
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 640;
    const c = canvas.getContext("2d")!;
    const sky = c.createLinearGradient(0, 0, 0, 640);
    sky.addColorStop(0, `hsl(${h} 70% 75%)`);
    sky.addColorStop(1, `hsl(${h + 60} 60% 45%)`);
    c.fillStyle = sky;
    c.fillRect(0, 0, 900, 640);
    c.fillStyle = "rgba(20,30,40,.7)";
    for (let i = 0; i < 6; i += 1) c.fillRect(60 + i * 135, 400 - i * 34, 110, 300);
    return canvas.toDataURL("image/png").split(",")[1];
  }, hue);
  const file = path.join(files, name);
  await writeFile(file, Buffer.from(data!, "base64"));
  return file;
}

async function withCard(
  page: Page,
  title: string,
  run: (agent: MockAgentWorkspace) => Promise<void>,
) {
  const agent = await seedMockAgentWorkspace({ repoPrefix: "send-card-", title });
  try {
    await agent.client.sendAgentMessage(agent.agentId, "Tell Jordan the crates left");
    await agent.client.waitForFinish(agent.agentId, 30_000);
    await page.setViewportSize(PHONE);
    await page.addInitScript((size) => {
      const key = "@paseo:app-settings";
      const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (!kept.uiBaseFontSize) localStorage.setItem(key, JSON.stringify({ ...kept, uiBaseFontSize: size }));
    }, 15);
    await openAgentChat(page, agent);
    const plugin = {
      id: "chatbridge-approve",
      directory: path.join(FIXTURES, "chatbridge-approve"),
    };
    await withInstalledPreparedPlugins([plugin], async () => {
      await approveClientPluginsInUi(page, [plugin.id]);
      await run(agent);
    });
  } finally {
    await agent.cleanup();
  }
}

async function heard(agent: MockAgentWorkspace): Promise<string> {
  return JSON.stringify(
    await agent.client.fetchAgentTimeline(agent.agentId, { limit: 200 } as never),
  );
}

/** Moves a waiting send into the past while the daemon is down. */
async function backdate(host: IsolatedHostDaemon, id: string, ms: number) {
  const all = await readdir(host.paseoHome, { recursive: true });
  const record = all.find((entry) => entry.endsWith(`${id}/send.json`))!;
  const file = path.join(host.paseoHome, record);
  const json = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...json, askedAt: json.askedAt - ms }));
}

test("ask, fold, find it again, restart, edit, send, tell the agent", async ({
  page,
  isolatedHost,
}) => {
  await withCard(page, "Dock crates", async (agent) => {
    const notes = path.join(files, "packing-notes.md");
    const { id } = await ask(agent.agentId, { files: [notes] });
    const card = page.getByTestId("send-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText("Jordan Lee");
    await expect(card.getByText("15551234567@s.whatsapp.net")).toHaveCount(0);
    await card.getByTestId("send-card-details").click();
    await expect(card.getByText(/15551234567@s\.whatsapp\.net/)).toBeVisible();
    await shoot(page, "flow-1-details-phone");
    await card.getByTestId("send-card-details").click();

    // The file he opens is the plugin's own copy: changing the original afterwards changes nothing.
    await writeFile(notes, "changed after the ask");
    await card.getByTestId("send-card-file").click();
    await expect(page.getByText("The exact words of this file.").first()).toBeVisible({
      timeout: 30_000,
    });
    await shoot(page, "flow-2-file-open-phone");
    await openAgentChat(page, agent);

    await card.getByTestId("send-card-fold").click();
    const line = page.getByTestId("send-card-line");
    await expect(line).toContainText("Message to Jordan Lee waits");
    await shoot(page, "flow-3-folded-phone");
    expect(await sent()).toEqual([]);

    await page.goto("/needs-you");
    await expect(page.getByTestId("send-card")).toBeVisible({ timeout: 60_000 });
    await shoot(page, "flow-4-needs-you-phone");
    await page.getByTestId("send-card-chat").click();
    await expect(line.or(page.getByTestId("send-card"))).toBeVisible({ timeout: 30_000 });

    await isolatedHost.restart(() => backdate(isolatedHost, id, 2 * 24 * 3_600_000 + 60_000));
    await openAgentChat(page, agent);
    await expect(card).toContainText("WhatsApp · 1 file · 2 d", { timeout: 60_000 });
    expect(await sent()).toEqual([]);

    await card.getByTestId("send-card-edit").click();
    const input = page.getByTestId("edit-view-input");
    await input.fill("Hi Jordan, crates left. See you Saturday!");
    const finish = card.getByTestId("edit-view-Done");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "flow-5-edit-keyboard-phone", "edit-view-input");
    await expect(finish).toBeInViewport({ ratio: 1 });
    await expect(card.getByText("packing-notes.md")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await finish.click();
    await expect(card.getByTestId("send-card-edited")).toContainText("Changed");
    await card.getByTestId("send-card-main").click();
    await expect(card).toContainText("Asked 2 days ago. Still send it?");
    await shoot(page, "flow-6-old-confirm-phone");
    expect(await sent()).toEqual([]);
    await card.getByTestId("send-card-main").dblclick();
    await expect(page.getByTestId("send-card-done")).toContainText(/Sent \d\d:\d\d to Jordan Lee/, {
      timeout: 30_000,
    });
    await shoot(page, "flow-7-sent-phone");
    expect(await sent()).toEqual([
      {
        allowed: true,
        mode: "ok",
        text: "Hi Jordan, crates left. See you Saturday!",
        files: ["packing-notes.md"],
      },
    ]);
    await expect
      .poll(() => heard(agent), { timeout: 60_000 })
      .toContain("The owner changed the text on the card");
    expect(await heard(agent)).toContain(
      "Hi Jordan, the crates left this morning. See you Friday!",
    );
    const [status] = (await post("/status", { profile: "personal", id })).sends;
    expect(status).toMatchObject({
      state: "sent",
      text: "Hi Jordan, crates left. See you Saturday!",
    });
  });
});

test("pictures: plain, long, files, pictures", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const again = async (name: string, over: object) => {
      const { id } = await ask(agent.agentId, over);
      await expect(page.getByTestId("send-card")).toBeVisible();
      await page.waitForTimeout(800);
      await shootEverywhere(page, name, "send-card-main");
      await post("/withdraw", { profile: "personal", id });
      await expect(page.getByTestId("send-card")).toHaveCount(0);
    };
    const pdf = path.join(files, "price-list-december.pdf");
    await again("plain", {});
    await again("no-name", { chat_name: null });
    await again("long", { text: LONG });
    await again("long-file", { text: LONG, files: [pdf] });
    await again("one-file", {
      platform: "zalo",
      chat_id: "g7712345678",
      ref: "g7712345678",
      chat_name: "Nhóm giao hàng Sài Gòn",
      text: "Chào cả nhà, bảng giá tháng 12 đây ạ.",
      files: [pdf],
    });
    await again("one-picture", { images: [await picture(page, "dock.png", 200)] });
    await again("five", {
      text: LONG.slice(0, 330),
      images: [
        await picture(page, "one.png", 20),
        await picture(page, "two.png", 120),
        await picture(page, "three.png", 260),
      ],
      files: [
        pdf,
        path.join(
          files,
          "a-very-long-file-name-that-nobody-should-ever-give-to-a-real-invoice-2026.xlsx",
        ),
      ],
    });
  });
});

test("pictures: failed, unclear, part, sending, several, Needs you", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    const quiet = card.getByTestId("send-card-quiet");

    await mode("blocked");
    await ask(agent.agentId);
    await main.click();
    await expect(card).toContainText("Not sent. WhatsApp said no");
    await shootEverywhere(page, "failed", "send-card-problem");
    await mode("ok");
    await main.click();
    await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 30_000 });
    await shootEverywhere(page, "sent", "send-card-done");
    await page.getByTestId("send-card-done").getByRole("button", { name: "Close" }).click();
    await expect(page.getByTestId("send-card-done")).toHaveCount(0);

    await mode("timeout");
    await ask(agent.agentId, { text: "Is the gate open?" });
    await main.click();
    await expect(card).toContainText("It may have gone out");
    await shoot(page, "unclear-phone");
    const before = (await sent()).length;
    await quiet.click();
    await expect(card).toContainText("Send it a second time?");
    await shoot(page, "unclear-again-phone");
    expect((await sent()).length).toBe(before);
    await quiet.click();
    await main.click();
    await expect(page.getByTestId("send-card-done")).toBeVisible();
    await page.getByTestId("send-card-done").getByRole("button", { name: "Close" }).click();

    await mode("part");
    await ask(agent.agentId, {
      platform: "zalo",
      files: [path.join(files, "packing-notes.md"), path.join(files, "price-list-december.pdf")],
    });
    await main.click();
    await expect(card).toContainText("2 of 3 messages went out");
    await expect(quiet).toHaveCount(0);
    await shoot(page, "part-phone");
    await main.click();
    await expect(card).toHaveCount(0);

    await mode("slow");
    await ask(agent.agentId, { text: "One" });
    await main.click();
    // Folded at once, and it says so.
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("send-card-line")).toContainText("Sending to Jordan Lee");
    await shoot(page, "sending-phone");
    await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 40_000 });

    await mode("ok");
    await ask(agent.agentId);
    await ask(agent.agentId, {
      platform: "zalo",
      chat_name: "Nhóm giao hàng Sài Gòn",
      text: "Chào cả nhà",
      files: [path.join(files, "price-list-december.pdf")],
    });
    await ask(null, {
      chat_name: "Mai",
      text: "Good morning Mai",
    });
    await expect(page.getByTestId("send-card-line")).toHaveCount(1);
    await shootEverywhere(page, "several", "send-card-line");
    await card.getByTestId("send-card-edit").click();
    await shoot(page, "edit-phone", "edit-view-input");
    await page.setViewportSize(PHONE_KEYBOARD);
    await page.getByTestId("edit-view-input").fill(LONG);
    await shoot(page, "edit-long-keyboard-phone", "edit-view-input");
    await expect(card.getByTestId("edit-view-Done")).toBeInViewport({ ratio: 1 });
    await card.getByTestId("edit-view-Cancel").click();
    // Another width draws the card anew, which ends an edit.
    await page.setViewportSize(SCREENS.mac);
    await card.getByTestId("send-card-edit").click();
    await shoot(page, "edit-mac", "edit-view-input");
    await card.getByTestId("edit-view-Cancel").click();
    await page.setViewportSize(PHONE);
    const more: string[] = [];
    for (let n = 1; n <= 5; n += 1)
      more.push((await ask(agent.agentId, { text: `Number ${n}`, chat_name: `Friend ${n}` })).id);
    const moreLines = page.getByTestId("send-card-more-lines");
    await expect(page.getByTestId("send-card-done")).toBeVisible();
    await expect(moreLines).toHaveText("6 more");
    await shoot(page, "many-phone", "send-card-more-lines");
    await moreLines.click();
    await expect(page.getByTestId("send-card-line")).toHaveCount(6);
    await shoot(page, "many-open-phone", "send-card-line");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "many-keyboard-phone", "send-card-line");
    await expect(card.getByTestId("send-card-main")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await page.getByTestId("send-card-line").filter({ hasText: "Friend 5" }).click();
    await expect(card).toContainText("Number 5");
    await expect(card).toHaveCount(1);
    await card.getByTestId("send-card-fold").click();
    await expect(card).toHaveCount(0);
    await shoot(page, "all-folded-phone", "send-card-line");
    for (const id of more) await post("/withdraw", { profile: "personal", id });
    await page.goto("/needs-you");
    await expect(card).toHaveCount(3, { timeout: 60_000 });
    await shootEverywhere(page, "needs-you", "send-card");
  });
});

test("a set: edit, remove, stop in the middle, restart, and no message twice", async ({
  page,
  isolatedHost,
}) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    const done = page.getByTestId("send-card-done");
    const out = async () =>
      (await sent()).filter((s) => s.allowed && s.mode === "ok").map((s) => s.text);
    const { id } = await askSet(agent.agentId, [
      {
        text: "Morning Jordan! The crates left the dock at seven.",
        images: [await picture(page, "dock.png", 200)],
      },
      {
        text: "Two of them are marked fragile, so please check these first when they arrive on Friday.",
      },
      { text: "The packing list is here.", files: [path.join(files, "price-list-december.pdf")] },
    ]);
    await expect(card).toContainText("WhatsApp · 3 messages · now");
    await expect(main).toHaveText("Send all 3");
    await page.waitForTimeout(800);
    await shootEverywhere(page, "set", "send-card-main");
    await card.getByTestId("send-card-fold").click();
    await expect(page.getByTestId("send-card-line")).toContainText("3 messages to Jordan Lee wait");
    await shoot(page, "set-folded-phone", "send-card-line");
    await page.getByTestId("send-card-line").click();

    await card.getByTestId("send-card-edit").nth(1).click();
    await expect(card).toContainText("message 2 of 3");
    await page.getByTestId("edit-view-input").fill("Two are fragile. Please check them first.");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "set-edit-keyboard-phone", "edit-view-input");
    await expect(card.getByTestId("edit-view-Done")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await card.getByTestId("edit-view-Done").click();
    await expect(card.getByTestId("send-card-Undo")).toBeVisible();
    const remove = async (nth: number) => {
      await card.getByTestId("send-card-edit").nth(nth).click();
      await card.getByTestId("edit-view-Remove").click();
    };
    for (let n = 0; n < 3; n += 1) await remove(0);
    await expect(main).toBeDisabled();
    await shoot(page, "set-all-removed-phone", "send-card-removed");
    await card.getByTestId("send-card-Put back").nth(1).click();
    await card.getByTestId("send-card-Put back").nth(1).click();
    await expect(main).toHaveText("Send both");
    // Put back with his words, not the agent's.
    await expect(card).toContainText("Two are fragile. Please check them first.");
    await expect(card.getByTestId("send-card-Undo")).toBeVisible();
    await shootEverywhere(page, "set-changed", "send-card-removed");
    expect(await sent()).toEqual([]);

    await mode("blocked,ok");
    // A tap right after the card came up counts for nothing, and another width draws it anew.
    await page.waitForTimeout(3000);
    await main.click();
    await page.waitForTimeout(700);
    console.log("after Send:", (await page.locator("body").innerText()).slice(-700));
    await expect(card).toContainText("Not sent. WhatsApp said no");
    await expect(main).toHaveText("Try again");
    await main.click();
    await expect(done).toContainText(/Sent \d\d:\d\d to Jordan Lee: 2 messages/, {
      timeout: 30_000,
    });
    await shoot(page, "set-sent-phone", "send-card-done");
    expect(await out()).toEqual([
      "Two are fragile. Please check them first.",
      "The packing list is here.",
    ]);
    await expect
      .poll(() => heard(agent), { timeout: 60_000 })
      .toContain("1. the owner removed it, so it was not sent");
    expect((await post("/status", { profile: "personal", id })).sends[0]).toMatchObject({
      state: "sent",
    });
    await done.getByRole("button", { name: "Close" }).click();

    // Paseo goes down while the second one goes out.
    await mode("ok,slow,ok");
    await askSet(agent.agentId, [{ text: "one" }, { text: "two" }, { text: "three" }]);
    await main.click();
    await expect.poll(out, { timeout: 30_000 }).toContain("one");
    const underWay = page.getByTestId("send-card-line");
    await expect(underWay).toContainText("Sending 2 of 3 to Jordan Lee", { timeout: 30_000 });
    await shoot(page, "set-sending-line-phone", "send-card-line");
    await underWay.click();
    await expect(card.getByTestId("send-card-mark").nth(1)).toContainText("Sending");
    await shoot(page, "set-sending-phone", "send-card-mark");
    await isolatedHost.restart();
    await openAgentChat(page, agent);
    await expect(card).toContainText("1 of 3 messages went out", { timeout: 60_000 });
    await expect(main).toHaveText("Send the other 2");
    await shoot(page, "set-after-restart-phone", "send-card-problem");
    await main.click();
    await expect(done).toContainText("3 messages", { timeout: 30_000 });
    expect((await out()).slice(2)).toEqual(["one", "two", "three"]);
  });
});

test("pictures of a set: failed, unclear, part, long, Needs you", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    const quiet = card.getByTestId("send-card-quiet");
    const words = [
      "The crates left the dock at seven.",
      "Two of them are marked fragile.",
      "See you Friday!",
    ];
    const set = (over: object = {}) =>
      askSet(
        agent.agentId,
        words.map((text) => ({ text })),
        over,
      );

    await mode("ok,blocked,ok");
    await set();
    await main.click();
    await expect(card).toContainText("1 of 3 messages went out, then it stopped. WhatsApp said no");
    await expect(main).toHaveText("Send the other 2");
    await expect(quiet).toHaveText("Stop here");
    await shootEverywhere(page, "set-failed", "send-card-problem");
    await quiet.click();
    await expect(card).toHaveCount(0);

    await mode("ok,timeout,ok");
    await set({ platform: "zalo" });
    await main.click();
    await expect(card).toContainText("Message 2 of 3 may have gone out");
    await expect(card.getByTestId("send-card-edit")).toHaveCount(0);
    await shootEverywhere(page, "set-unclear", "send-card-problem");
    await quiet.click();
    await expect(card).toContainText("Send message 2 a second time?");
    await shoot(page, "set-unclear-again-phone");
    await quiet.click();
    await main.click();
    await expect(card).toContainText("2 of 3 messages went out");
    await expect(main).toHaveText("Send the other one");
    await shoot(page, "set-settled-phone");
    await main.click();
    await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 30_000 });
    expect((await sent()).map((s) => s.text)).toEqual([...words.slice(0, 2), ...words]);
    await page.getByTestId("send-card-done").getByRole("button", { name: "Close" }).click();

    await mode("part,ok");
    const two = [path.join(files, "packing-notes.md"), path.join(files, "price-list-december.pdf")];
    await askSet(agent.agentId, [{ text: words[0]!, files: two }, { text: words[1]! }, { text: words[2]! }], { platform: "zalo" });
    await main.click();
    await expect(card).toContainText("Message 1 of 3 went out only in part");
    await shoot(page, "set-part-phone", "send-card-problem");
    // The lowest the card gets: the reason scrolls, the buttons stay.
    await page.setViewportSize(PHONE_KEYBOARD);
    await expect(main).toBeInViewport({ ratio: 1 });
    await expect(quiet).toBeInViewport({ ratio: 1 });
    await shoot(page, "set-part-keyboard-phone", "send-card-problem");
    await page.setViewportSize(PHONE);
    await main.click();
    await expect(main).toHaveText("Close", { timeout: 30_000 });
    await shoot(page, "set-part-end-phone", "send-card-problem");
    await main.click();

    await mode("ok");
    await askSet(agent.agentId, [
      { text: LONG },
      {
        text: "",
        images: [await picture(page, "one.png", 20), await picture(page, "two.png", 120)],
      },
      {
        text: "",
        files: [
          path.join(
            files,
            "a-very-long-file-name-that-nobody-should-ever-give-to-a-real-invoice-2026.xlsx",
          ),
        ],
      },
      ...words.map((text) => ({ text })),
    ]);
    await expect(main).toHaveText("Send all 6");
    await page.waitForTimeout(800);
    await shootEverywhere(page, "set-long", "send-card-main");
    await page.setViewportSize(PHONE_KEYBOARD);
    await expect(main).toBeInViewport({ ratio: 1 });
    await shoot(page, "set-long-keyboard-phone", "send-card-main");
    await page.setViewportSize(PHONE);
    for (let n = 0; n < 12 && (await card.getByTestId("send-card-more").count()) > 0; n += 1) {
      await card.getByTestId("send-card-more").click();
      await page.waitForTimeout(500);
    }
    await expect(card.getByTestId("send-card-more")).toHaveCount(0);
    await expect(card.getByText(words[2]!)).toBeInViewport();
    await shoot(page, "set-long-end-phone", "send-card-main");
    await page.goto("/needs-you");
    await expect(card).toHaveCount(1, { timeout: 60_000 });
    await page.waitForTimeout(800);
    await shootEverywhere(page, "set-needs-you", "send-card");
  });
});

// What he complained about on 2026-12-26: two one-line messages to himself did not fit.
test("on his phone: one, two, three and eight messages", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    const body = card.getByTestId("send-card-body");
    const texts = [
      "Test 1 of 2 from Paseo.",
      "Test 2 of 2: both came with one Send.",
      "The crates left the dock this morning and should be with you before Friday.",
      "Two are fragile.",
      "Please open those first.",
      "The packing list comes tonight.",
      "Call me when the truck is there.",
      "See you Friday!",
    ];
    const all = async (count: number, name: string) => {
      const words = texts.slice(0, count).map((text) => ({ text }));
      const { id } =
        count === 1
          ? await ask(agent.agentId, { ...words[0], chat_name: "self" })
          : await askSet(agent.agentId, words, { chat_name: "self" });
      await expect(card).toHaveCount(1);
      await page.waitForTimeout(600);
      await shoot(page, name, "send-card-main");
      return id;
    };
    const gone = async (id: string) => {
      await post("/withdraw", { profile: "personal", id });
      await expect(card).toHaveCount(0);
    };
    const textSize = async (size: number) => {
      await keepStorageOnNextLoad(page);
      await page.evaluate((next) => {
        const key = "@paseo:app-settings";
        const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(key, JSON.stringify({ ...kept, uiBaseFontSize: next }));
      }, size);
      await openAgentChat(page, agent);
    };

    await gone(await all(1, "phone-one"));
    const two = await all(2, "phone-two");
    await expect(card).toContainText("You");
    const height = (await card.boundingBox())!.height;
    console.log("height of two one-line messages", height);
    expect(height).toBeLessThan(210);
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await textSize(18);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(600);
    await shoot(page, "phone-two-text18", "send-card-main");
    const quiet = card.getByTestId("send-card-quiet");
    expect(await quiet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await card.getByTestId("send-card-edit").first().click();
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "phone-edit-text18", "edit-view-input");
    await expect(card.getByTestId("edit-view-Done")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await card.getByTestId("edit-view-Cancel").click();
    await gone(two);
    await gone(await all(8, "phone-eight-text18"));
    await textSize(15);
    await gone(await all(3, "phone-three"));
    await gone(await all(8, "phone-eight"));
  });
});

// The Mac app: it knows only the Mac's Paseo, which holds a link to the machine with the chat.
test("Send from an app that reaches this machine through a second daemon", async ({ page }) => {
  const agent = await seedMockAgentWorkspace({ repoPrefix: "send-card-", title: "Dock crates" });
  const mac = await startIsolatedHostDaemon(
    `srv_mac_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
  );
  const macClient = await connectDaemonClient<{
    connect(): Promise<void>;
    close(): Promise<void>;
    addHost(input: { connection: string }): Promise<unknown>;
    listHosts(): Promise<{ hosts: { status: string }[] }>;
  }>({ clientIdPrefix: "send-card-mac", port: mac.port });
  const omen = await connectDaemonClient<{
    connect(): Promise<void>;
    close(): Promise<void>;
    listConnectedClients(options: { includeInternal: boolean }): Promise<{
      sessions: { viaSessionId?: string; accountLabel?: string }[];
    }>;
  }>({ clientIdPrefix: "send-card-omen" });
  const overTheLink = async () =>
    (await omen.listConnectedClients({ includeInternal: true })).sessions.filter(
      (s) => s.viaSessionId,
    );
  const plugin = { id: "chatbridge-approve", directory: path.join(FIXTURES, "chatbridge-approve") };
  try {
    await agent.client.sendAgentMessage(agent.agentId, "Tell Jordan the crates left");
    await agent.client.waitForFinish(agent.agentId, 30_000);
    await macClient.addHost({ connection: `127.0.0.1:${getE2EDaemonPort()}` });
    await expect
      .poll(async () => (await macClient.listHosts()).hosts[0]?.status, { timeout: 30_000 })
      .toBe("online");

    await page.setViewportSize(SCREENS.mac);
    await page.goto("/");
    await replaceHostsAndReload(page, [{ serverId: mac.serverId, label: "Mac", port: mac.port }]);
    await expect(page.getByTestId("sidebar-hosts-trigger")).toBeVisible({ timeout: 60_000 });
    // From here on every socket of the page must go to the Mac.
    const sockets: string[] = [];
    page.on("websocket", (socket) => {
      if (socket.url().includes("/ws")) sockets.push(new URL(socket.url()).port);
    });
    await expect
      .poll(async () => (await overTheLink()).length, { timeout: 60_000 })
      .toBeGreaterThan(0);
    await withInstalledPreparedPlugins([plugin], async () => {
      await keepStorageOnNextLoad(page);
      await openAgentChat(page, agent, getServerId());
      await approveClientPluginsInUi(page, [plugin.id]);
      const { id } = await askSet(agent.agentId, [
        { text: "The crates left this morning." },
        { text: "See you Friday!" },
        { text: "Ken" },
      ]);
      const card = page.getByTestId("send-card");
      await expect(card).toBeVisible({ timeout: 60_000 });
      await shoot(page, "second-daemon-1-card", "send-card-main");
      await card.getByTestId("send-card-edit").nth(2).click();
      await card.getByTestId("edit-view-Remove").click();
      await card.getByTestId("send-card-main").click();
      await expect(page.getByTestId("send-card-done")).toContainText(
        /Sent \d\d:\d\d to Jordan Lee: 2 messages/,
        { timeout: 30_000 },
      );
      await expect(page.getByText(/Only you can answer/)).toHaveCount(0);
      await shoot(page, "second-daemon-2-sent", "send-card-done");
      expect(await sent()).toEqual([
        { allowed: true, mode: "ok", text: "The crates left this morning.", files: [] },
        { allowed: true, mode: "ok", text: "See you Friday!", files: [] },
      ]);
      const [status] = (await post("/status", { profile: "personal", id })).sends;
      expect(status).toMatchObject({ state: "sent" });
    });
    expect([...new Set(sockets)]).toEqual([String(mac.port)]);
    console.log("sessions over the link", JSON.stringify(await overTheLink()));
  } finally {
    await omen.close();
    await macClient.close();
    await agent.cleanup();
    await mac.close();
  }
});

// ---- An early yes, a time, and the Sends page ----

const CHIP = (key: string) => `send-card-chip-${key}`;

const askLater = (agentId: string, over: object = {}) =>
  askSet(
    agentId,
    [
      {
        text: "Hi Jordan, the cash report of {month} is ready. The total is {total}. {note}",
        later: ["cash-report.pdf"],
      },
    ],
    { job: { sentence: "note", wait: null }, ...over },
  );

async function fill(id: string, over: object = {}) {
  await mkdir(path.join(files, "out"), { recursive: true });
  const report = path.join(files, "out", "cash-report.pdf");
  await writeFile(report, Buffer.alloc(120_000, 3));
  await utimes(report, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  return post("/fill", {
    v: 4,
    profile: "personal",
    id,
    values: { month: "December", total: "12.4M", note: "Two invoices are still open." },
    files: [report],
    refused: null,
    give_up: null,
    ...over,
  });
}

/** A bright picture behind the app, for both themes. */
async function brightBackground(page: Page) {
  const file = await picture(page, "bright.png", 40);
  await page.goto("/settings");
  const sidebar = page.getByTestId("settings-sidebar");
  await expect(sidebar).toBeVisible({ timeout: 60_000 });
  await sidebar.getByRole("button", { name: "Appearance", exact: true }).click();
  const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
  await page.getByTestId("settings-background-add").click();
  await (await chooser).setFiles(file);
  await expect(page.getByTestId("settings-background-undo")).toBeVisible({ timeout: 15_000 });
}

async function setTextSize(page: Page, size: number) {
  await keepStorageOnNextLoad(page);
  await page.evaluate((next) => {
    const key = "@paseo:app-settings";
    const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...kept, uiBaseFontSize: next }));
  }, size);
}

test("when done: yes first, the job fills it in, it counts down, he stops it", async ({ page }) => {
  await withCard(page, "Cash report", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    const quiet = card.getByTestId("send-card-quiet");
    const line = page.getByTestId("send-card-line");
    const { id } = await askLater(agent.agentId);
    await expect(main).toHaveText("Send when done");
    await expect(card.getByTestId("send-card-blank")).toHaveCount(3);
    await shootEverywhere(page, "job-1-ask", "send-card-main");
    await card.getByTestId("send-card-plan").click();
    await shoot(page, "job-2-terms-phone", "send-card-terms-panel");
    await card.getByTestId("send-card-quiet").click();
    await page.setViewportSize(SCREENS.mac);
    await card.getByTestId("send-card-plan").click();
    await shoot(page, "job-2-terms-mac", "send-card-terms-panel");
    await page.setViewportSize(PHONE);
    await card.getByTestId("send-card-plan").or(card.getByTestId("send-card-terms-panel")).click();
    await card.getByTestId(CHIP("wait-0")).click();
    await card.getByTestId("send-card-quiet").click();
    await expect(card.getByTestId("send-card-plan")).toContainText("at once when the job is done");
    await card.getByTestId("send-card-plan").click();
    await card.getByTestId(CHIP("wait-10")).click();
    await main.click();
    await expect(line).toBeVisible();
    await shoot(page, "job-3-armed-line-phone");
    expect(await sent()).toEqual([]);
    await line.click();
    await expect(card.getByTestId("send-card-plan")).toContainText("You said yes until");
    await shootEverywhere(page, "job-4-armed", "send-card-plan");
    await card.getByTestId("send-card-fold").click();
    await expect(card).toHaveCount(0);

    // The countdown opens by itself, though he folded the card.
    await fill(id);
    await expect(card.getByTestId("send-card-countdown")).toContainText(/Goes out in 9:\d\d/, {
      timeout: 30_000,
    });
    await expect(card).toContainText("The total is 12.4M");
    await expect(card.getByTestId("send-card-filled")).toHaveCount(3);
    await expect(main).toHaveText("Stop");
    await shootEverywhere(page, "job-5-countdown", "send-card-countdown");
    await main.click();
    await expect(main).toHaveText("Send");
    await expect(card.getByTestId("send-card-countdown")).toHaveCount(0);
    await expect(card).toContainText("It does not go out by itself");
    await shoot(page, "job-6-stopped-phone");
    expect(await sent()).toEqual([]);
    await main.click();
    await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 30_000 });
    expect(await sent()).toEqual([
      {
        allowed: true,
        mode: "ok",
        text: "Hi Jordan, the cash report of December is ready. The total is 12.4M. Two invoices are still open.",
        files: ["cash-report.pdf"],
      },
    ]);
    await page.getByTestId("send-card-done").getByRole("button", { name: "Close" }).click();

    // At once: no tap after the yes.
    const second = await askLater(agent.agentId);
    await card.getByTestId("send-card-plan").click();
    await card.getByTestId(CHIP("wait-0")).click();
    await main.click();
    await fill(second.id);
    await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 40_000 });
    expect(await sent()).toHaveLength(2);
    await page.getByTestId("send-card-done").getByRole("button", { name: "Close" }).click();

    // He is typing when the job ends: it waits for him, with the numbers in his own words.
    const typing = await askLater(agent.agentId, { job: { sentence: "note", wait: 0 } });
    await expect(card).toContainText("The agent asks for no wait");
    await expect(card).toContainText("note: the agent writes up to 200 characters here");
    await main.click();
    await line.click();
    await card.getByTestId("send-card-edit").first().click();
    await page.getByTestId("edit-view-input").fill("Jordan, {month} is ready: {total}.");
    await fill(typing.id);
    await expect(card).toContainText("you were changing it when the job was done", { timeout: 30_000 });
    await expect(page.getByTestId("edit-view-input")).toHaveValue("Jordan, December is ready: 12.4M.");
    await shoot(page, "job-9-typing-when-done-phone", "edit-view-input");
    await card.getByTestId("edit-view-Done").click();
    await main.click();
    await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 40_000 });
    expect((await sent()).at(-1).text).toBe("Jordan, December is ready: 12.4M.");
    await page.getByTestId("send-card-done").getByRole("button", { name: "Close" }).click();

    // The project's check says no, and the gaps of a job that did not work out.
    const third = await askLater(agent.agentId);
    await main.click();
    await fill(third.id, { refused: "the total does not match the bank: 12.4M and 12.1M" });
    await expect(card).toContainText("the total does not match the bank", { timeout: 30_000 });
    await expect(main).toHaveText("Try again");
    await shoot(page, "job-7-check-said-no-phone", "send-card-problem");
    await quiet.click();
    await expect(card).toHaveCount(0);
    const fourth = await askLater(agent.agentId);
    await main.click();
    await fill(fourth.id, { values: { month: "December" }, files: [], give_up: "the bank page was down" });
    await expect(card).toContainText("the bank page was down", { timeout: 30_000 });
    await expect(card).toContainText("Missing");
    await expect(card.getByTestId("send-card-extra")).toBeDisabled();
    await shootEverywhere(page, "job-8-gaps", "send-card-problem");
    expect(await sent()).toHaveLength(3);
  });
});

test("the edit view: its ways out, the blanks, and a pull that folds", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    const input = page.getByTestId("edit-view-input");
    const line = page.getByTestId("send-card-line");
    const words = card.getByTestId("send-card-edit");
    const pdf = path.join(files, "price-list-december.pdf");
    await ask(agent.agentId, { text: LONG, files: [pdf, path.join(files, "packing-notes.md")] });
    await expect(card).toBeVisible();
    // A card that opens takes no cursor, or the phone's keyboard would come up by itself.
    await expect(input).toHaveCount(0);

    await words.click();
    await expect(input).toBeFocused();
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "edit-1-long-files-keyboard-phone", "edit-view-chips");
    // Only the words scroll up and down.
    const scrollers = await card.evaluate(
      (el) => [...el.querySelectorAll("*")].filter((x) => x.scrollHeight > x.clientHeight + 1 && ["auto", "scroll"].includes(getComputedStyle(x).overflowY)).map((x) => x.getAttribute("data-testid") ?? x.tagName),
    );
    expect(scrollers).toEqual(["edit-view-input"]);
    await expect(card.getByTestId("edit-view-chip").first()).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);

    await input.fill("Not this.");
    await card.getByTestId("edit-view-Cancel").click();
    await expect(card.getByTestId("send-card-edited")).toHaveCount(0);
    await expect(card).toContainText("the crates left the dock");

    // Folded while he types: his words stay.
    await words.click();
    await input.fill("Short now.");
    await card.getByTestId("send-card-fold").click();
    await expect(card).toHaveCount(0);
    await line.click();
    await expect(input).toHaveCount(0);
    await expect(card).toContainText("Short now.");
    await expect(card.getByTestId("send-card-edited")).toBeInViewport({ ratio: 1 });
    await shoot(page, "edit-2-changed-phone", "send-card-edited");
    await card.getByTestId("send-card-Undo").click();
    await expect(card.getByTestId("send-card-edited")).toHaveCount(0);

    // A pull on its top. A short one springs back.
    const pull = async (by: number) => {
      const { x, y, width } = (await card.boundingBox())!;
      await page.mouse.move(x + width / 3, y + 20);
      await page.mouse.down();
      await page.mouse.move(x + width / 3, y + 20 + by / 2, { steps: 6 });
      await page.waitForTimeout(150);
      await page.mouse.move(x + width / 3, y + 20 + by, { steps: 6 });
      await page.waitForTimeout(150);
      if (by > 60) await shoot(page, "edit-3-pulled-phone");
      await page.mouse.up();
      await page.waitForTimeout(600);
    };
    const top = (await card.boundingBox())!.y;
    await pull(30);
    expect((await card.boundingBox())!.y).toBeCloseTo(top, 0);
    await pull(90);
    await expect(card).toHaveCount(0);
    await expect(line).toBeVisible();
    expect(await sent()).toEqual([]);

    await askLater(agent.agentId, { chat_name: "Mai" });
    await expect(card).toContainText("Mai");
    await words.click();
    // Three parts the agent fills in, and the file it still makes.
    await expect(card.getByTestId("edit-view-chip")).toHaveCount(4);
    await input.fill("The total is ");
    await expect(card.getByTestId("edit-view-insert")).toHaveCount(3);
    await card.getByTestId("edit-view-insert").filter({ hasText: "total" }).click();
    await expect(input).toHaveValue("The total is {total}");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "edit-4-blanks-keyboard-phone", "edit-view-insert");
    await input.fill("The {sum} is in.");
    await shoot(page, "edit-5-strange-blank-keyboard-phone", "edit-view-input");
    await page.setViewportSize(PHONE);
    await card.getByTestId("edit-view-Done").click();
    await expect(card.getByTestId("send-card-main")).toBeDisabled();
    await shoot(page, "edit-6-strange-blank-phone", "send-card-main");

    await askSet(
      agent.agentId,
      [{ text: "Hi Mai, the report of {month} is ready. The total is {total}.", files: [pdf] }, { text: "See you Friday!" }],
      { chat_name: "Bill", job: { sentence: null, wait: null } },
    );
    await card.getByTestId("send-card-fold").click();
    await line.filter({ hasText: "Bill" }).click();
    await words.first().click();
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "edit-7-remove-and-blanks-keyboard-phone", "edit-view-Remove");
    await page.setViewportSize(SCREENS.mac);
    await words.first().click();
    await shoot(page, "edit-7-remove-and-blanks-mac", "edit-view-Remove");
  });
});

test("later: a time in one tap, change it, take a file off, and it goes out", async ({ page }) => {
  await withCard(page, "Cash report", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    const line = page.getByTestId("send-card-line");
    const plan = card.getByTestId("send-card-plan");
    await ask(agent.agentId, {
      files: [path.join(files, "packing-notes.md"), path.join(files, "price-list-december.pdf")],
    });
    await expect(main).toHaveText("Send");
    await shootEverywhere(page, "later-1-plain", "send-card-main");
    await card.getByTestId("send-card-extra").click();
    await expect(card.getByTestId("send-card-time-panel")).toBeVisible();
    await shoot(page, "later-2-panel-phone", "send-card-time-panel");
    await card.getByTestId("send-card-quiet").click();
    await page.setViewportSize(SCREENS.mac);
    await card.getByTestId("send-card-extra").click();
    await shoot(page, "later-2-panel-mac", "send-card-time-panel");
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(1500);
    if ((await card.getByTestId("send-card-time-panel").count()) === 0) await card.getByTestId("send-card-extra").click();
    await card.getByTestId(CHIP("own")).click();
    await card.getByTestId(CHIP("day-2")).click();
    await card.getByTestId("send-card-time").fill("99");
    await expect(main).toBeDisabled();
    await card.getByTestId("send-card-time").fill("0830");
    await shoot(page, "later-3-own-time-phone", "send-card-time");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "later-3-own-time-keyboard-phone", "send-card-time");
    await expect(card.getByTestId("send-card-time")).toBeInViewport({ ratio: 1 });
    await expect(main).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await main.click();
    await expect(line).toContainText("08:30");
    await shoot(page, "later-4-line-phone");

    await line.click();
    await expect(plan).toContainText("08:30");
    await shootEverywhere(page, "later-5-scheduled", "send-card-plan");
    await card.getByTestId("send-card-edit").first().click();
    await page.getByTestId("edit-view-input").fill("Hi Jordan, only the price list today.");
    await card.getByTestId("edit-view-chip-X").first().click();
    await expect(card.getByTestId("edit-view-chip-Undo2")).toHaveCount(1);
    await shoot(page, "later-6-edit-phone", "edit-view-input");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "later-6-edit-keyboard-phone", "edit-view-input");
    const finish = card.getByTestId("edit-view-Done");
    await expect(finish).toBeInViewport({ ratio: 1 });
    const save = (await finish.boundingBox())!;
    const lowest = (await page.getByTestId("edit-view-input").boundingBox())!;
    expect(lowest.y + lowest.height).toBeLessThanOrEqual(save.y);
    await page.setViewportSize(PHONE);
    await finish.click();
    await expect(card.getByTestId("send-card-edited")).toContainText("Changed, without packing-notes.md");
    await shoot(page, "later-6-changed-phone", "send-card-edited");
    await main.click();
    await expect(line).toContainText("08:30");
    expect(await sent()).toEqual([]);
    await expect.poll(() => heard(agent), { timeout: 60_000 }).toContain("packing-notes.md");

    // The agent's own idea of a time, and it goes out by itself.
    const at = Date.now() / 1000 + 25;
    await ask(agent.agentId, { chat_name: "Mai", text: "Lunch is here.", at });
    await expect(card).toContainText("Lunch is here.");
    await shoot(page, "later-7-proposed-phone", "send-card-plan");
    await main.click();
    await expect(page.getByTestId("send-card-done")).toContainText("Mai", { timeout: 60_000 });
    expect((await sent()).map((s) => s.text)).toEqual(["Lunch is here."]);
  });
});

test("the Sends page: empty, every part, text 18, a bright background", async ({ page }) => {
  await withCard(page, "Cash report", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    const openPage = async () => {
      await card.first().getByTestId("send-card-details").click();
      await card.first().getByTestId("send-card-All sends").click();
      await expect(page.getByTestId("sends-page")).toBeVisible({ timeout: 30_000 });
    };
    const first = await ask(agent.agentId);
    await openPage();
    await post("/withdraw", { profile: "personal", id: first.id });
    await expect(page.getByText(/^Not sent, /)).toBeVisible({ timeout: 30_000 });
    await shoot(page, "page-1-one-over-phone", "sends-row");

    await openAgentChat(page, agent);
    const zalo = { platform: "zalo", chat_name: "Nhóm giao hàng Sài Gòn" };
    await ask(agent.agentId, { ...zalo, text: "Chào cả nhà, bảng giá tháng 12 đây ạ.", files: [path.join(files, "price-list-december.pdf")] });
    await card.getByTestId("send-card-extra").click();
    await card.getByTestId(CHIP("tomorrow")).click();
    await main.click();
    await expect(page.getByTestId("send-card-line")).toHaveCount(1);
    await askSet(agent.agentId, [{ text: LONG }, { text: "See you Friday!" }], { chat_name: "Mai" });
    await expect(card).toContainText("Mai");
    await card.getByTestId("send-card-extra").click();
    await card.getByTestId(CHIP("own")).click();
    await card.getByTestId(CHIP("day-5")).click();
    await main.click();
    await expect(page.getByTestId("send-card-line")).toHaveCount(2);
    await askLater(agent.agentId, { chat_name: "Bill Turner" });
    await expect(card).toContainText("Bill Turner");
    await main.click();
    await expect(page.getByTestId("send-card-line")).toHaveCount(3);
    await ask(agent.agentId, { text: "Is the gate open?" });
    await expect(card).toContainText("Is the gate open?");
    await main.click();
    await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 30_000 });
    const counting = await askLater(agent.agentId, { chat_name: "Thư" });
    await expect(card).toContainText("Thư");
    await main.click();
    await fill(counting.id);
    await expect(card.getByTestId("send-card-countdown")).toBeVisible({ timeout: 30_000 });
    await ask(agent.agentId, { chat_name: "Friend with a very long name that does not fit on a phone", text: "One more" });
    await openPage();
    await page.waitForTimeout(800);
    const parts = page.getByTestId("sends-page");
    await expect(parts.getByTestId("sends-Needs you").getByTestId("send-card")).toHaveCount(2);
    await expect(parts.getByTestId("sends-Waits for a job").getByTestId("sends-row")).toHaveCount(1);
    await expect(parts.getByTestId("sends-Scheduled").getByTestId("sends-row")).toHaveCount(2);
    await shootEverywhere(page, "page-2-all", "sends-row");
    // Another theme brings the page back to its top.
    const low = (name: string) =>
      shoot(page, name, "sends-row", async () => {
        await parts.getByTestId("sends-row").last().scrollIntoViewIfNeeded();
        await page.waitForTimeout(500);
      });
    await low("page-3-bottom-phone");
    await parts.getByTestId("sends-Scheduled").getByTestId("sends-row").first().click();
    await expect(parts.getByTestId("sends-Scheduled").getByTestId("send-card")).toHaveCount(1);
    // Another theme draws the page anew, with the row closed.
    await shoot(page, "page-4-row-open-phone", undefined, async () => {
      const scheduled = parts.getByTestId("sends-Scheduled");
      if ((await scheduled.getByTestId("send-card").count()) === 0) await scheduled.getByTestId("sends-row").first().click();
      await scheduled.getByTestId("send-card").scrollIntoViewIfNeeded();
      await page.waitForTimeout(1300);
    });
    await parts.getByTestId("sends-Last 7 days").getByTestId("sends-row").first().click();
    await shoot(page, "page-5-over-open-phone", undefined, async () => {
      const over = parts.getByTestId("sends-Last 7 days");
      if ((await over.getByTestId("send-card").count()) === 0) await over.getByTestId("sends-row").first().click();
      await over.getByTestId("send-card").scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
    });

    const url = page.url();
    await expect(parts.getByTestId("sends-Scheduled").getByTestId("send-card")).toHaveCount(0);
    await parts.getByTestId("sends-Scheduled").getByTestId("sends-row").first().click();
    await parts.getByTestId("sends-Scheduled").getByTestId("send-card-fold").click();
    await expect(parts.getByTestId("sends-Scheduled").getByTestId("send-card")).toHaveCount(0);
    await setTextSize(page, 18);
    await keepStorageOnNextLoad(page);
    await page.goto(url);
    await expect(page.getByTestId("sends-row").first()).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(800);
    await shoot(page, "page-6-text18-phone", "sends-row");
    await low("page-6-text18-bottom-phone");
    await setTextSize(page, 15);
    await keepStorageOnNextLoad(page);
    await brightBackground(page);
    await keepStorageOnNextLoad(page);
    await page.goto(url);
    await expect(page.getByTestId("sends-row").first()).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    await shootEverywhere(page, "bright-page", "sends-row");
    await low("bright-page-bottom-phone");
    await keepStorageOnNextLoad(page);
    await openAgentChat(page, agent);
    await expect(card).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(800);
    await shootEverywhere(page, "bright-chat", "send-card");
    await keepStorageOnNextLoad(page);
    await page.goto("/needs-you");
    await expect(card.first()).toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveCount(2);
    const row = page.getByText("2 scheduled");
    await expect(row).toBeVisible();
    await shootEverywhere(page, "bright-needs-you", "send-card");
    await row.click();
    await expect(page.getByTestId("sends-page")).toBeVisible({ timeout: 30_000 });
  });
});

test("Sends in the settings, and an empty page", async ({ page }) => {
  await withCard(page, "Cash report", async () => {
    await page.setViewportSize(SCREENS.mac);
    const opened = await page.evaluate(() => location.pathname);
    const server = /\/h\/([^/]+)/.exec(opened)![1]!;
    await keepStorageOnNextLoad(page);
    await page.goto(`/h/${server}/plugin/chatbridge-approve/surface/sends`);
    await expect(page.getByTestId("sends-empty")).toBeVisible({ timeout: 60_000 });
    await page.setViewportSize(PHONE);
    await shootEverywhere(page, "page-0-empty", "sends-empty");
    await keepStorageOnNextLoad(page);
    await page.goto(`/plugins/hosts/${server}/chatbridge-approve/sends`);
    await expect(page.getByText("Time to stop it")).toBeVisible({ timeout: 60_000 });
    await shootEverywhere(page, "settings");
  });
});

const BOX = "fretztoolsvietnam@gmail.com";
const THREAD = {
  id: "19a2f0",
  from: "Mai Tran <mai.tran@example.com>",
  at: Math.floor(Date.now() / 1000) - 26 * 3600,
  text: "Dear Ken,\n\nCan you send me the new price list before the weekend? We also need to know when the crates leave, because the warehouse is closed on Monday.\n\nMai",
};
const FIVE = ["an.le@example.com", "warehouse.saigon@example.com", "bao.pham.accounting@long-company-name.example.com", "ken@example.com", "tuan@example.com"];
const LONG_SUBJECT = "Price list for January 2027, the two changes you asked for, and the packing notes for the crates that leave on Friday";
const LETTER = "Hi Mai,\n\nThank you for your mail. The new price list for January is in the files, with the two changes you asked for.\n\nThe crates leave the dock on Friday, so they should be with you on Tuesday.\n\nBest,";

async function mailbox() {
  const box = path.join(process.env.E2E_PASEO_HOME!, "plugin-data/chatbridge-approve/mail/vn");
  await mkdir(box, { recursive: true });
  await writeFile(path.join(box, "box.json"), JSON.stringify({ address: BOX, kind: "gmail", signature: { text: "Ken Nguyen\nFretz Tools Vietnam\n+84 900 000 000" } }));
}

const askMail = (agentId: string | null, subject: string, mail: object = {}, over: object = {}) =>
  ask(agentId, {
    ...{ platform: "email", ref: "vn", chat_id: BOX, chat_name: null, text: `Subject: ${subject}\n\n${LETTER}` },
    mail: { to: ["mai.tran@example.com"], cc: [], thread: null, ...mail },
    ...over,
  });

test("email pictures: a reply, a long one, files, its ends, text 18, the wide window", async ({ page }) => {
  await mailbox();
  await withCard(page, "Fretz mail", async (agent) => {
    const card = page.getByTestId("send-card");
    const three = () => [
      path.join(files, "price-list-december.pdf"),
      path.join(files, "packing-notes.md"),
      path.join(files, "a-very-long-file-name-that-nobody-should-ever-give-to-a-real-invoice-2026.xlsx"),
    ];
    const gone = async (id: string) => {
      await post("/withdraw", { profile: "personal", id });
      await expect(card).toHaveCount(0);
    };
    const round = async (size: number) => {
      const plain = await askMail(agent.agentId, "Price list for January");
      await expect(card).toBeVisible();
      await page.waitForTimeout(800);
      await shootEverywhere(page, `mail-1-plain-${size}`, "send-card-main");
      await gone(plain.id);
      const reply = await askMail(agent.agentId, "Re: Price list for January", { thread: THREAD });
      await expect(card).toContainText("Reply by email");
      await page.waitForTimeout(800);
      await shootEverywhere(page, `mail-2-reply-${size}`, "send-card-main");
      await card.getByTestId("send-card-answers").click();
      await shoot(page, `mail-2-reply-open-${size}-phone`);
      await gone(reply.id);
      const full = await askMail(agent.agentId, LONG_SUBJECT, { cc: FIVE, thread: THREAD }, { files: three() });
      await expect(card).toContainText("3 files");
      await page.waitForTimeout(800);
      await shootEverywhere(page, `mail-3-full-${size}`, "send-card-main");
      for (const screen of ["phone", "mac"] as const) {
        await page.setViewportSize(SCREENS[screen]);
        await page.waitForTimeout(500);
        for (let i = 0; i < 4 && (await card.getByTestId("send-card-more").isVisible()); i += 1) {
          await card.getByTestId("send-card-more").click();
          await page.waitForTimeout(700);
          await shoot(page, `mail-3-full-${size}-down${i + 1}-${screen}`);
        }
      }
      await page.setViewportSize(PHONE);
      await card.getByTestId("send-card-body").evaluate((el) => el.scrollTo(0, 0));
      for (const field of ["to", "cc", "subject"]) {
        await card.getByTestId(`send-card-edit-${field}`).click();
        await page.setViewportSize(PHONE_KEYBOARD);
        await shoot(page, `mail-4-edit-${field}-${size}-phone`, "edit-view-input");
        await expect(card.getByTestId("edit-view-Done")).toBeInViewport({ ratio: 1 });
        await page.setViewportSize(PHONE);
        await card.getByTestId("edit-view-Cancel").click();
      }
      await gone(full.id);
    };
    await round(15);
    await keepStorageOnNextLoad(page);
    await setTextSize(page, 18);
    await openAgentChat(page, agent);
    await round(18);
    await keepStorageOnNextLoad(page);
    await setTextSize(page, 15);
    await openAgentChat(page, agent);
    await brightBackground(page);
    await keepStorageOnNextLoad(page);
    await openAgentChat(page, agent);
    const bright = await askMail(agent.agentId, LONG_SUBJECT, { cc: FIVE, thread: THREAD }, { files: three() });
    await expect(card).toBeVisible();
    await page.waitForTimeout(800);
    await shootEverywhere(page, "mail-5-bright", "send-card-main");
    await gone(bright.id);
    const picturesIn = await askMail(agent.agentId, "Pictures of the crates", {}, { images: [await picture(page, "crates-at-the-dock.png", 200), await picture(page, "x.png", 90)], files: [path.join(files, "packing-notes.md")] });
    await expect(card.getByText("crates-at-the-dock.png")).toBeAttached({ timeout: 30_000 });
    await shootEverywhere(page, "mail-15-pictures", "send-card-main");
    await card.getByTestId("send-card-more").click();
    await card.getByText("packing-notes.md").scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    await shoot(page, "mail-15-pictures-down-phone");
    await gone(picturesIn.id);
  });
});

test("email: change it, send it, and the agent hears it", async ({ page }) => {
  await mailbox();
  await withCard(page, "Fretz mail", async (agent) => {
    const card = page.getByTestId("send-card");
    const input = page.getByTestId("edit-view-input");
    const done = card.getByTestId("edit-view-Done");
    const { id } = await askMail(agent.agentId, "Price list", { cc: ["an.le@example.com"], thread: THREAD }, { files: [path.join(files, "packing-notes.md")] });
    await card.getByTestId("send-card-edit-to").click();
    await expect(input).toHaveValue("mai.tran@example.com");
    await input.fill("mai.tran@example.com\nmia@example");
    await done.click();
    await expect(card).toContainText("mia@example is not an email address");
    await expect(card.getByTestId("send-card-main")).toBeDisabled();
    await shootEverywhere(page, "mail-6-wrong-address");
    await card.getByTestId("send-card-edit-to").click();
    await input.fill("mai.tran@example.com, boss@example.com");
    await done.click();
    await card.getByTestId("send-card-edit-cc").click();
    await input.fill("");
    await done.click();
    await expect(card.getByTestId("send-card-add-cc")).toBeVisible();
    await card.getByTestId("send-card-edit-subject").click();
    await input.fill("Price list for January");
    await done.click();
    await card.getByTestId("send-card-edit").click();
    await expect(input).toHaveValue(LETTER);
    await input.fill("Hi Mai, here it is.");
    await done.click();
    await shootEverywhere(page, "mail-7-changed");
    await page.waitForTimeout(1200);
    await card.getByTestId("send-card-main").click();
    await expect.poll(() => sent().then((all) => all.length), { timeout: 30_000 }).toBe(1);
    await shoot(page, "mail-8-sent-phone");
    expect(await sent()).toEqual([
      {
        ...{ allowed: true, mode: "ok", text: "Subject: Price list for January\n\nHi Mai, here it is.", files: ["packing-notes.md"] },
        mail: { from: BOX, to: ["mai.tran@example.com", "boss@example.com"], cc: [], thread: THREAD.id, signature: true },
      },
    ]);
    await expect.poll(() => heard(agent), { timeout: 60_000 }).toContain("The owner changed To. You asked for mai.tran@example.com.");
    expect((await post("/status", { profile: "personal", id })).sends[0]).toMatchObject({ state: "sent" });

    // A wish in the subject, an unclear end, and Needs you.
    await askMail(agent.agentId, "Price list");
    await expect(card).toBeVisible();
    await card.getByTestId("send-card-edit-subject").click();
    await input.fill("Price list {add the month}");
    await expect(done).toContainText("Let agent edit");
    // A window of another size draws the card anew, with his words kept.
    await shootEverywhere(page, "mail-9-note");
    await card.getByTestId("send-card-main").click();
    await expect(card).toHaveCount(0);

    await askMail(agent.agentId, "Price list for this month");
    await expect(card).toBeVisible();
    await mode("timeout");
    await page.waitForTimeout(1200);
    await card.getByTestId("send-card-main").click();
    await expect(card).toContainText("It may have gone out", { timeout: 30_000 });
    await shootEverywhere(page, "mail-10-unclear");
    await askMail(null, "A second one", { to: FIVE });
    await page.goto("/needs-you");
    await expect(page.getByTestId("send-card").first()).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    await shootEverywhere(page, "mail-11-needs-you");
  });
});

test("email for later and for the end of a job, on the Sends page", async ({ page }) => {
  await mailbox();
  await withCard(page, "Fretz mail", async (agent) => {
    const card = page.getByTestId("send-card");
    await askMail(agent.agentId, "Offer {number}", {}, { job: { sentence: null, wait: null }, text: "Subject: Offer {number}\n\nHi Mai,\n\nthe offer is ready. The total is {total}." });
    await expect(card).toContainText("Send when done");
    await shootEverywhere(page, "mail-12-job", "send-card-main");
    await card.getByTestId("send-card-main").click();
    await page.waitForTimeout(2000);
    await askMail(agent.agentId, LONG_SUBJECT, { to: FIVE });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.first().getByTestId("send-card-details").click();
    await shoot(page, "mail-13-details-phone");
    await card.first().getByTestId("send-card-All sends").click();
    await expect(page.getByTestId("sends-page")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1000);
    await shootEverywhere(page, "mail-14-page");
  });
});
