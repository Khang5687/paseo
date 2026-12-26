// Throwaway: drives the chatbridge plugin's send card with a fake sender and takes its pictures.
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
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

test.describe.configure({ mode: "parallel", timeout: 420_000 });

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
    body: JSON.stringify({ v: "messages" in body ? 3 : 2, ...body }),
  });
  const json = await res.json();
  expect(res.ok, JSON.stringify(json)).toBe(true);
  return json;
}

interface Words {
  text: string;
  images?: string[];
  files?: string[];
}

function askSet(agentId: string | null, messages: Words[], over: object = {}) {
  const { text: _text, images: _images, files: _files, ...rest } = askBody(agentId, over);
  return post("/send", {
    ...rest,
    messages: messages.map((m) => ({ images: [], files: [], ...m })),
  });
}

const ask = (agentId: string | null, over: object = {}) => post("/send", askBody(agentId, over));

function askBody(agentId: string | null, over: object) {
  return {
    kind: "send",
    platform: "wa",
    ref: "15551234567@s.whatsapp.net",
    chat_id: "15551234567@s.whatsapp.net",
    chat_name: "Jordan Lee",
    profile: "personal",
    agent_id: agentId,
    qid: null,
    planned_at: null,
    text: "Hi Jordan, the crates left this morning. See you Friday!",
    images: [],
    files: [],
    ...over,
  };
}

async function shoot(page: Page, name: string, focus?: string) {
  const dir = path.resolve(__dirname, "../../test-results/pictures");
  await mkdir(dir, { recursive: true });
  if (focus) await expect(page.getByTestId(focus).first()).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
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
    const input = page.getByTestId("send-card-input");
    await input.fill("Hi Jordan, crates left. See you Saturday!");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "flow-5-edit-keyboard-phone", "send-card-input");
    await expect(card.getByTestId("send-card-main")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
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
    await again("allow", { kind: "allow", files: ["/tmp/not-there-yet/film.mp4"] });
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
    await expect(card.getByRole("progressbar")).toBeVisible();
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
      text: "Queued from last night",
      qid: "q1",
      planned_at: Math.floor(Date.now() / 1000) - 600,
    });
    await expect(page.getByTestId("send-card-line")).toHaveCount(1);
    await shootEverywhere(page, "several", "send-card-line");
    await card.getByTestId("send-card-edit").click();
    await shoot(page, "edit-phone", "send-card-input");
    await page.setViewportSize(PHONE_KEYBOARD);
    await page.getByTestId("send-card-input").fill(LONG);
    await shoot(page, "edit-long-keyboard-phone", "send-card-input");
    await expect(card.getByTestId("send-card-main")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(SCREENS.mac);
    await shoot(page, "edit-mac", "send-card-input");
    await page.setViewportSize(PHONE);
    await card.getByTestId("send-card-quiet").click();
    const more: string[] = [];
    for (let n = 1; n <= 5; n += 1)
      more.push((await ask(agent.agentId, { text: `Number ${n}`, chat_name: `Friend ${n}` })).id);
    await expect(page.getByTestId("send-card-line")).toHaveCount(6);
    await shoot(page, "many-phone", "send-card-line");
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

test("missed: a queued send that got no card", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    const missed = (over: object) =>
      post("/missed", {
        platform: "wa",
        ref: "15551234567@s.whatsapp.net",
        chat_id: "15551234567@s.whatsapp.net",
        chat_name: "Jordan Lee",
        profile: "personal",
        agent_id: agent.agentId,
        planned_at: Math.floor(Date.now() / 1000) - 60,
        text: "Hi Jordan, here is the December report.",
        maybe_out: false,
        images: [],
        files: ["/gone/december-report.pdf"],
        ...over,
      });
    await missed({
      qid: "m1",
      reason: "the project's own check said no: money report not checked: december-report.pdf",
    });
    await expect(card).toContainText("money report not checked");
    await expect(card.getByTestId("send-card-main")).toHaveText("Close");
    await expect(card.getByTestId("send-card-quiet")).toHaveCount(0);
    await expect(card.getByTestId("send-card-edit")).toHaveCount(0);
    await shootEverywhere(page, "missed", "send-card-problem");
    await expect
      .poll(() => heard(agent), { timeout: 60_000 })
      .toContain("was NOT sent at its planned time");
    await card.getByTestId("send-card-fold").click();
    await expect(page.getByTestId("send-card-line")).toContainText("Not sent to Jordan Lee");
    await shoot(page, "missed-folded-phone", "send-card-line");
    await missed({
      qid: "m2",
      agent_id: null,
      chat_name: "Mai",
      files: [],
      reason: "Paseo no longer knows how this send ended",
      maybe_out: true,
    });
    await page.goto("/needs-you");
    await expect(card).toHaveCount(2, { timeout: 60_000 });
    await shootEverywhere(page, "missed-needs-you", "send-card");
    await card.first().getByTestId("send-card-main").click();
    await expect(card).toHaveCount(1);
    expect(await sent()).toEqual([]);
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
    await expect(main).toHaveText("Send 3 messages");
    await page.waitForTimeout(800);
    await shootEverywhere(page, "set", "send-card-main");
    await card.getByTestId("send-card-fold").click();
    await expect(page.getByTestId("send-card-line")).toContainText("3 messages to Jordan Lee wait");
    await shoot(page, "set-folded-phone", "send-card-line");
    await page.getByTestId("send-card-line").click();

    await card.getByTestId("send-card-edit").nth(1).click();
    await expect(card).toContainText("message 2 of 3");
    await page.getByTestId("send-card-input").fill("Two are fragile. Please check them first.");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "set-edit-keyboard-phone", "send-card-input");
    await expect(main).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await main.click();
    await expect(card.getByTestId("send-card-Undo edit")).toBeVisible();
    const remove = async (nth: number) => {
      await card.getByTestId("send-card-edit").nth(nth).click();
      await card.getByTestId("send-card-extra").click();
    };
    for (let n = 0; n < 3; n += 1) await remove(0);
    await expect(main).toBeDisabled();
    await shoot(page, "set-all-removed-phone", "send-card-removed");
    await card.getByTestId("send-card-Put back").nth(1).click();
    await card.getByTestId("send-card-Put back").nth(1).click();
    await expect(main).toHaveText("Send 2 messages");
    // Put back with his words, not the agent's.
    await expect(card).toContainText("Two are fragile. Please check them first.");
    await expect(card.getByTestId("send-card-Undo edit")).toBeVisible();
    await shootEverywhere(page, "set-changed", "send-card-removed");
    expect(await sent()).toEqual([]);

    await mode("blocked,ok");
    await main.click();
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
    await expect(main).toHaveText("Send 6 messages");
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
    await shoot(page, "phone-edit-text18", "send-card-input");
    await expect(main).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await card.getByTestId("send-card-quiet").click();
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
      await card.getByTestId("send-card-extra").click();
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

/** Taps the middle of a button and says how to tap the same spot again. */
async function tapInPlace(page: Page, button: ReturnType<Page["getByTestId"]>) {
  await expect(button).toBeEnabled();
  const box = (await button.boundingBox())!;
  const again = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await again();
  return again;
}

for (const [screen, testID, name] of [
  ["phone", "send-card-main", "Done is not Send"],
  ["mac", "send-card-main", "Done is not Send"],
  ["phone", "send-card-quiet", "Cancel is not Don't send"],
  ["mac", "send-card-quiet", "Cancel is not Don't send"],
] as const) {
  test(`double tap: ${name} (${screen})`, async ({ page }) => {
    await withCard(page, "Dock crates", async (agent) => {
      await page.setViewportSize(SCREENS[screen]);
      const card = page.getByTestId("send-card");
      const main = card.getByTestId("send-card-main");
      await askSet(agent.agentId, [{ text: "The crates left the dock." }, { text: "See you Friday!" }]);
      await card.getByTestId("send-card-edit").first().click();
      await expect(page.getByTestId("send-card-input")).toBeVisible();
      const again = await tapInPlace(page, card.getByTestId(testID));
      await page.waitForTimeout(150);
      await again();
      await page.waitForTimeout(1500);
      expect(await sent()).toEqual([]);
      await expect(main).toHaveText("Send 2 messages");
      await expect(card).toContainText("The crates left the dock.");
      await main.click();
      await expect(page.getByTestId("send-card-done")).toBeVisible({ timeout: 30_000 });
      expect((await sent()).map((s) => s.text)).toEqual(["The crates left the dock.", "See you Friday!"]);
    });
  });
}

for (const [testID, name, after] of [
  ["send-card-main", "Send is not Yes, send", "Yes, send"],
  ["send-card-quiet", "Not now is not Don't send", "Send"],
] as const) {
  test(`double tap on an old card: ${name}`, async ({ page, isolatedHost }) => {
    await withCard(page, "Dock crates", async (agent) => {
      const card = page.getByTestId("send-card");
      const main = card.getByTestId("send-card-main");
      const { id } = await ask(agent.agentId);
      await isolatedHost.restart(() => backdate(isolatedHost, id, 2 * 24 * 3_600_000));
      await openAgentChat(page, agent);
      await expect(card).toContainText("2 d", { timeout: 60_000 });
      if (testID === "send-card-quiet") {
        await main.click();
        await expect(main).toHaveText("Yes, send");
      }
      const again = await tapInPlace(page, card.getByTestId(testID));
      await page.waitForTimeout(150);
      await again();
      await page.waitForTimeout(1500);
      expect(await sent()).toEqual([]);
      await expect(main).toHaveText(after);
    });
  });
}

test("double tap: in Needs you the next card is not sent", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    await ask(agent.agentId, { text: "For Jordan" });
    await ask(agent.agentId, { text: "For Mai", chat_name: "Mai" });
    await page.goto("/needs-you");
    await expect(card).toHaveCount(2, { timeout: 60_000 });
    const again = await tapInPlace(page, card.first().getByTestId("send-card-main"));
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    await again();
    await page.waitForTimeout(1500);
    expect((await sent()).map((s) => s.text)).toEqual(["For Jordan"]);
    await expect(card).toHaveCount(1);
  });
});

test("double tap in Needs you: Undo edit is not Send, and a key press after it counts", async ({ page }) => {
  await withCard(page, "Dock crates", async (agent) => {
    const card = page.getByTestId("send-card");
    const main = card.getByTestId("send-card-main");
    await askSet(agent.agentId, [{ text: "Agent words" }, { text: "See you Friday!" }]);
    await page.goto("/needs-you");
    await expect(card).toBeVisible({ timeout: 60_000 });
    // The last message, so its "Undo edit" stands right above the buttons.
    await card.getByTestId("send-card-edit").nth(1).click();
    await page.getByTestId("send-card-input").fill("His own words");
    await main.click();
    const undo = card.getByTestId("send-card-Undo edit");
    await expect(undo).toBeVisible();
    await expect(main).toBeEnabled();
    const link = (await undo.boundingBox())!;
    const button = (await main.boundingBox())!;
    const x = Math.max(link.x, button.x) + 6;
    expect(x).toBeLessThan(link.x + link.width);
    for (let tap = 0; tap < 2; tap += 1) {
      await page.mouse.click(x, link.y + link.height / 2);
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(1500);
    expect(await sent()).toEqual([]);
    expect((await main.boundingBox())!.y).toBeLessThan(link.y + link.height / 2);
    await expect(undo).toHaveCount(0);
    await main.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBe(2);
  });
});
