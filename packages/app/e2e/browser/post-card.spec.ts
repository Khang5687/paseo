// Throwaway: drives the post card of agent-home as the owner would and takes its pictures.
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, isolatedHostTest as test, type Locator, type Page } from "../support/fixtures";
import {
  openAgentChat,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import type { IsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { withInstalledPreparedPlugins } from "../support/helpers/plugin-fixture";

const PORT = 47930 + Number(process.env.TEST_WORKER_INDEX ?? 0);
const FIXTURES = path.resolve(__dirname, "../fixtures");
process.env.POST_CARD_PORT = String(PORT);

// The owner's phone: 1080x2376 at 3x.
const PHONE = { width: 360, height: 792 };
const PHONE_KEYBOARD = { width: 360, height: 492 };
const SCREENS = {
  phone: PHONE,
  "ipad-tall": { width: 820, height: 1180 },
  "ipad-wide": { width: 1180, height: 820 },
  mac: { width: 1440, height: 900 },
};
const PAGE = "https://xdaforums.com/t/throwback32.4812514/post-90620001";
const THEIRS = "Great module! Does it hide itself from other apps? My bank app checks for root, and it found something after I installed it. Also, where do I put the obb file? I copied it to Android/obb, but the game hangs on the loading screen every time I start it.";
const REPLY = "Thanks! The module adds files to /system, so other apps can see them. I'm working on hiding them on KernelSU.\n\nPut the .obb file next to the APK in Add game. In the normal Android/obb folder the app won't find it.";

let files: string;

test.describe.configure({ mode: "parallel", timeout: 420_000 });
test.beforeEach(async () => {
  files = await mkdtemp(path.join(tmpdir(), "post-card-files-"));
});

async function post(route: string, agentId: string | null, body: object = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ v: 1, agent_id: agentId, ...body }),
  });
  const json = await res.json();
  expect(res.ok, JSON.stringify(json)).toBe(true);
  return json;
}

const ask = (agentId: string | null, over: object = {}) =>
  post("/ask", agentId, {
    site: "xda",
    to: "yaros1av",
    where: "Throwback32 thread",
    page: PAGE,
    title: null,
    their_words: THEIRS,
    live_text: null,
    text: REPLY,
    files: [],
    not_before: null,
    ...over,
  });
const revise = (agentId: string, id: string, text: string) =>
  post("/revise", agentId, { id, text, title: null, files: null, not_before: null });
const inHours = (hours: number) => Date.now() / 1000 + hours * 3600;

async function shoot(page: Page, name: string, focus?: string) {
  const dir = path.resolve(__dirname, "../../test-results/pictures");
  await mkdir(dir, { recursive: true });
  if (focus) await expect(page.getByTestId(focus).first()).toBeVisible();
  await page.waitForTimeout(1100); // the buttons are awake again
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(dir, `${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** No line of the card is cut without a "More" that says so. */
async function expectNothingCut(card: Locator) {
  const body = card.getByTestId("send-card-body");
  const hidden = () => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  if ((await hidden()) > 8) await expect(card.getByTestId("send-card-more")).toBeVisible();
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
  run: (agent: MockAgentWorkspace) => Promise<void>,
  fontSize = 15,
) {
  const agent = await seedMockAgentWorkspace({ repoPrefix: "post-card-", title: "Throwback32" });
  try {
    await agent.client.sendAgentMessage(agent.agentId, "Answer the new comments on XDA");
    await agent.client.waitForFinish(agent.agentId, 30_000);
    await page.setViewportSize(PHONE);
    await page.addInitScript((size) => {
      const key = "@paseo:app-settings";
      const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (!kept.uiBaseFontSize) localStorage.setItem(key, JSON.stringify({ ...kept, uiBaseFontSize: size }));
    }, fontSize);
    await openAgentChat(page, agent);
    const plugin = { id: "post-card", directory: path.join(FIXTURES, "post-card") };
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

const state = async (agentId: string, id: string) =>
  (await post("/list", agentId)).posts.find((p: { id: string }) => p.id === id);

test("ask for a change, edit, post later, restart, post, done", async ({ page, isolatedHost }) => {
  await withCard(page, async (agent) => {
    const card = page.getByTestId("post-card");
    const main = card.getByTestId("send-card-main");
    const quiet = card.getByTestId("send-card-quiet");
    const line = page.getByTestId("post-card-line");
    const { id } = await ask(agent.agentId, { not_before: inHours(3) });
    await expect(card).toContainText("Reply to yaros1av");
    await expect(card).toContainText(/Goes out at .*\d\d:\d\d, not before/);
    await shootEverywhere(page, "1-reply", "send-card-main");
    await card.getByTestId("post-card-quote").click();
    await shoot(page, "1-reply-all-their-words-phone");
    await card.getByTestId("post-card-quote").click();
    await card.getByTestId("post-card-details").click();
    await shoot(page, "1-reply-details-phone");
    await card.getByTestId("post-card-details").click();

    await card.getByTestId("send-card-extra").click();
    await page.getByTestId("post-card-input").fill("Shorter. Leave KernelSU out.");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "2-wish-keyboard-phone", "post-card-input");
    await expect(main).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await main.click();
    await expect(line).toContainText("New version comes");
    await shoot(page, "3-changing-phone", "post-card-line");
    await line.getByTestId("post-card-line-open").click();
    await shoot(page, "3-changing-open-phone", "post-card");
    await expect.poll(() => heard(agent), { timeout: 60_000 }).toContain("Leave KernelSU out.");

    const second = REPLY.replace(" I'm working on hiding them on KernelSU.", "").replace("Put the", "Pick the");
    await revise(agent.agentId, id, second);
    await expect(card).toContainText("v2");
    await expect(card).toContainText("does it hide itself", { ignoreCase: true });
    await shootEverywhere(page, "4-new-version", "send-card-main");
    await expectNothingCut(card);
    await card.getByText("Show the old words").click();
    await shoot(page, "4-new-version-old-words-phone");
    await card.getByText("Hide the old words").click();

    await card.getByTestId("post-card-edit").click();
    const mine = `${second} It works from /sdcard/armbat too.`;
    await page.getByTestId("post-card-input").fill(mine);
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "5-edit-keyboard-phone", "post-card-input");
    await expect(main).toBeInViewport({ ratio: 1 });
    await expect(card.getByText("Reply to yaros1av")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await main.click();
    await expect(card.getByTestId("post-card-edited")).toBeVisible();
    await shoot(page, "6-edited-phone");
    await main.click();
    await expect(line).toContainText(/Goes out at .*\d\d:\d\d/);
    await shootEverywhere(page, "7-planned", "post-card-line");
    await page.getByTestId("post-card-cancel").click();
    await expect(card).toBeVisible();
    await main.click();
    await expect(line).toBeVisible();
    await line.getByTestId("post-card-line-open").click();
    await shoot(page, "7-planned-open-phone", "post-card");
    await card.getByTestId("post-card-stop").click();
    await expect(main).toHaveText("Post");
    await main.click();
    await expect(line).toBeVisible();

    await isolatedHost.restart();
    await page.goto("/needs-you");
    await expect(card).toContainText("Paseo restarted before it went out", { timeout: 60_000 });
    await shootEverywhere(page, "8-hold-needs-you", "post-card");
    await expect.poll(() => heard(agent), { timeout: 60_000 }).toContain("is on hold");
    await openAgentChat(page, agent);
    await expect(card).toContainText("Tap Post once more", { timeout: 60_000 });
    await shoot(page, "8-hold-phone");

    // The same post, now without a time.
    await post("/cancel", agent.agentId, { id });
    const now = (await ask(agent.agentId, { text: mine })).id;
    await expect(card).toContainText("now");
    await main.dblclick();
    await expect(line).toContainText("Goes out now");
    await shoot(page, "9-ready-phone", "post-card-line");
    await expect.poll(() => heard(agent), { timeout: 60_000 }).toContain("is approved. Post it now");
    expect((await post("/take", agent.agentId, { id: now })).text).toBe(mine);
    await line.getByTestId("post-card-line-open").click();
    await shoot(page, "9-posting-open-phone", "post-card");
    await post("/done", agent.agentId, { id: now, link: `${PAGE}1`, on_page: mine, title_on_page: null });
    await expect(page.getByTestId("post-card-done")).toContainText(/Posted \d\d:\d\d: reply to yaros1av/);
    await shootEverywhere(page, "10-posted", "post-card-done");
    await page.getByTestId("post-card-X").click();
    await expect(page.getByTestId("post-card-done")).toHaveCount(0);

    await ask(agent.agentId, { text: "No thanks" });
    await quiet.click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => heard(agent), { timeout: 60_000 }).toContain("was NOT posted");
  });
});

test("copy and open, on a site where he posts himself", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await context.route(/github\.com/, (route) => route.fulfill({ contentType: "text/html", body: "the page" }));
  await withCard(page, async (agent) => {
    const card = page.getByTestId("post-card");
    const main = card.getByTestId("send-card-main");
    const shot = await picture(page, "crash.png", 200);
    const issue = "https://github.com/Khang5687/throwback32/issues/12#issuecomment-1";
    const { id } = await ask(agent.agentId, {
      site: "github",
      where: "throwback32 issue 12",
      page: issue,
      to: "retro-ana",
      their_words: "It crashes on my Pixel 9.",
      text: "Fixed in 0.4.1, thanks!",
      files: [{ kind: "image", path: shot, seconds: null }],
    });
    await expect(main).toHaveText("Copy and open");
    await page.waitForTimeout(800);
    await shootEverywhere(page, "copy-1", "send-card-main");
    const popup = context.waitForEvent("page");
    await main.click();
    const opened = await popup;
    expect(opened.url()).toBe(issue);
    await opened.close();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Fixed in 0.4.1, thanks!");
    await expect(card).toContainText("Did you post it?");
    await shootEverywhere(page, "copy-2-did-you", "send-card-main");
    expect((await state(agent.agentId, id)).state).toBe("copied");
    await card.getByTestId("send-card-quiet").click();
    await expect(main).toHaveText("Copy and open");

    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error("no"));
      document.execCommand = () => false;
    });
    const again = context.waitForEvent("page");
    await main.click();
    await (await again).close();
    await expect(card).toContainText("Could not copy the text");
    await shoot(page, "copy-3-failed-phone");
    expect((await state(agent.agentId, id)).state).toBe("copied");
    await main.click();
    await expect(page.getByTestId("post-card-done")).toContainText(/Posted/);
    await expect.poll(() => heard(agent), { timeout: 60_000 }).toContain("the owner says he sees it");
  });
});

test("pictures: long, video, live change, wrong words, unclear, failed, several", async ({ page }) => {
  await withCard(page, async (agent) => {
    const card = page.getByTestId("post-card");
    const main = card.getByTestId("send-card-main");
    const me = agent.agentId;
    const drop = async (id: string) => {
      await post("/cancel", me, { id });
      await expect(card).toHaveCount(0);
    };
    const clip = path.join(files, "subway-surfers-op13.mp4");
    await writeFile(clip, Buffer.alloc(7_500_000, 3));
    const shot = await picture(page, "settings.png", 260);
    const long = `${REPLY}\n\n[VIDEO]\n\n${"Angry Birds 8.0.3 was 60 fps most of the time, though this is early preview. ".repeat(12)}`;

    await drop(await shootOne("short", { their_words: "Which phone?", text: "OnePlus 13." }));
    await drop(await shootOne("video", { files: [{ kind: "video", path: clip, seconds: 14.2 }] }));
    await drop(
      await shootOne("long-files", {
        text: long,
        files: [
          { kind: "video", path: clip, seconds: 14.2 },
          { kind: "image", path: shot, seconds: null },
        ],
      }),
    );
    await drop(
      await shootOne("other-site", { site: "lobsters", page: "https://lobste.rs/s/abc", where: null, text: "Yes, on both." }),
    );
    const lookalike = "github.com.login.pages.something.evil.org";
    const odd = await shootOne("odd-host", { site: lookalike, page: `https://${lookalike}/x`, text: "Hi" });
    await expect(card.getByTestId("post-card-details")).toContainText("something.evil.org");
    await drop(odd);
    await drop(
      await shootOne("new-post", { to: null, their_words: null, site: "hn", page: "https://news.ycombinator.com/submit", where: null, title: "Show HN: Throwback32, run 32-bit Android games on 64-bit phones", text: "I made an app that runs old 32-bit games on phones that only do 64-bit." }),
    );
    const live = await shootOne("live-change", {
      to: null,
      their_words: null,
      live_text: "Works on: OnePlus 13, Pixel 9 Pro XL.\nNeeds root for the module, not for the app.",
      text: "Works on: OnePlus 13, Pixel 9 Pro XL, Xperia 1 VII.\nNeeds root for the module only.",
    });
    await card.getByText("Show the old words").click();
    await shoot(page, "live-change-old-words-phone");

    await main.click();
    await post("/take", me, { id: live });
    await post("/done", me, { id: live, link: PAGE, on_page: "Works on: OnePlus 13, Pixel 9 Pro XL, Xperia 1 VII.\nNeeds root.", title_on_page: null });
    await expect(card).toContainText("does not show the words you approved");
    await shootEverywhere(page, "wrong-words", "send-card-main");
    await main.click();
    await expect(card).toHaveCount(0);

    const { id } = await ask(me);
    await main.click();
    await post("/take", me, { id });
    await post("/failed", me, { id, why: "XDA showed a blank page after the click", maybe_out: true });
    await expect(card).toContainText("It may be out");
    await shootEverywhere(page, "unclear", "send-card-main");
    await card.getByTestId("send-card-quiet").click();
    await expect(card).toContainText("Post it a second time?");
    await shoot(page, "unclear-again-phone");
    await main.click();
    await post("/take", me, { id });
    await post("/failed", me, { id, why: "XDA asks for the password again", maybe_out: false });
    await expect(card).toContainText("An earlier one may be out");
    await post("/failed", me, { id, why: "XDA asks for the password again", maybe_out: false });
    await expect(main).toHaveText("Try again");
    await shoot(page, "failed-phone");
    // He tries again, takes it back, and finds it on the page.
    await main.click();
    await page.getByTestId("post-card-cancel").click();
    await expect(main).toHaveText("Post");
    await card.getByTestId("post-card-details").click();
    await shoot(page, "out-already-phone");
    await card.getByText("It is out already").click();
    await expect(page.getByTestId("post-card-done")).toContainText("Posted");
    await page.getByTestId("post-card-X").click();
    await expect(page.getByTestId("post-card-done")).toHaveCount(0);
    await ask(me, { their_words: "Which phone?", text: "Oldest one" });

    for (const n of [1, 2, 3]) await ask(me, { to: `friend${n}`, text: `Number ${n}` });
    await ask(null, { site: "reddit", page: "https://www.reddit.com/r/androidgaming/", to: null, their_words: null, where: "r/androidgaming", text: "Hello" });
    await expect(page.getByTestId("post-card-line")).toHaveCount(3);
    await shootEverywhere(page, "several", "post-card-line");
    await page.setViewportSize(PHONE_KEYBOARD);
    await shoot(page, "several-keyboard-phone", "post-card-line");
    await expect(main).toBeInViewport({ ratio: 1 });
    await expect(card.getByText("Reply to yaros1av")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await page.goto("/needs-you");
    await expect(card).toHaveCount(5, { timeout: 60_000 });
    await shootEverywhere(page, "needs-you", "post-card");

    async function shootOne(name: string, over: object): Promise<string> {
      const asked = await ask(me, over);
      await expect(card).toBeVisible();
      await page.waitForTimeout(800);
      await shootEverywhere(page, name, "send-card-main");
      return asked.id;
    }
  });
});

test("big text", async ({ page }) => {
  await withCard(
    page,
    async (agent) => {
      await ask(agent.agentId, { not_before: inHours(30) });
      await expect(page.getByTestId("post-card")).toBeVisible();
      await shoot(page, "big-text-xda-phone", "send-card-main");
      await ask(agent.agentId, { site: "github", page: "https://github.com/a/b/issues/1", text: "Fixed." });
      await page.getByTestId("post-card-fold").or(page.getByTestId("post-card-ChevronDown")).click();
      await page.getByTestId("post-card-line-open").last().click();
      await shoot(page, "big-text-copy-phone", "send-card-main");
    },
    18,
  );
});

test("a tap never lands on words that just came up", async ({ page }) => {
  await withCard(page, async (agent) => {
    const card = page.getByTestId("post-card");
    const main = card.getByTestId("send-card-main");
    const { id } = await ask(agent.agentId);
    await expect(main).toBeEnabled();
    const box = (await main.boundingBox())!;
    const spot = [box.x + box.width / 2, box.y + box.height / 2] as const;

    // His finger is down on version 1 when version 2 comes, and stays until the buttons are awake again.
    await page.mouse.move(...spot);
    await page.mouse.down();
    await revise(agent.agentId, id, "Buy my app");
    await expect(card).toContainText("Buy my app");
    await page.waitForTimeout(1500);
    await page.mouse.up();
    await page.waitForTimeout(500);
    expect((await state(agent.agentId, id)).state).toBe("waiting");

    // Version 3 comes and he taps in the same moment.
    await revise(agent.agentId, id, "Buy my other app");
    await expect(card).toContainText("other app");
    await page.mouse.click(...spot);
    await page.waitForTimeout(500);
    expect((await state(agent.agentId, id)).state).toBe("waiting");

    // The same in Needs you, where the card above leaves and this one moves up.
    await ask(agent.agentId, { to: "second", text: "Second" });
    await ask(agent.agentId, { to: "third", text: "Third" });
    await page.goto("/needs-you");
    await expect(card).toHaveCount(3, { timeout: 60_000 });
    await expect(main.first()).toBeEnabled();
    await main.first().dblclick({ delay: 20 });
    await page.waitForTimeout(500);
    await page.mouse.down();
    await page.mouse.up();
    await expect(card).toHaveCount(2);
    await main.first().click();
    await expect(card).toHaveCount(1);
  });
});

for (const [testID, name] of [
  ["send-card-main", "Done is not Post"],
  ["send-card-quiet", "Cancel is not Don't post"],
] as const) {
  test(`double tap: ${name}`, async ({ page }) => {
    await withCard(page, async (agent) => {
      await page.setViewportSize(SCREENS.mac);
      const card = page.getByTestId("post-card");
      const button = card.getByTestId(testID);
      const { id } = await ask(agent.agentId);
      await card.getByTestId("post-card-edit").click();
      await page.getByTestId("post-card-input").fill("His words.");
      await expect(button).toBeEnabled();
      const box = (await button.boundingBox())!;
      for (let tap = 0; tap < 2; tap += 1) {
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(150);
      }
      await page.waitForTimeout(1500);
      expect((await state(agent.agentId, id)).state).toBe("waiting");
      await expect(card.getByTestId("send-card-main")).toHaveText("Post");
    });
  });
}

/** Moves a waiting post into the past while the daemon is down. */
async function backdate(host: IsolatedHostDaemon, id: string, ms: number) {
  const all = await readdir(host.paseoHome, { recursive: true });
  const file = path.join(host.paseoHome, all.find((entry) => entry.endsWith(`${id}/post.json`))!);
  const json = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...json, askedAt: json.askedAt - ms }));
}

test("double tap on an old card: Post is not Yes, post", async ({ page, isolatedHost }) => {
  await withCard(page, async (agent) => {
    const card = page.getByTestId("post-card");
    const main = card.getByTestId("send-card-main");
    const { id } = await ask(agent.agentId);
    await isolatedHost.restart(() => backdate(isolatedHost, id, 2 * 24 * 3_600_000));
    await openAgentChat(page, agent);
    await expect(card).toContainText("2 d", { timeout: 60_000 });
    await expect(main).toBeEnabled();
    const box = (await main.boundingBox())!;
    for (let tap = 0; tap < 2; tap += 1) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(1500);
    expect((await state(agent.agentId, id)).state).toBe("waiting");
    await expect(main).toHaveText("Yes, post");
  });
});

test("double tap in Needs you: a card that gets shorter takes no second tap", async ({ page }) => {
  await withCard(page, async (agent) => {
    const card = page.getByTestId("post-card");
    const main = card.getByTestId("send-card-main");
    const quiet = card.getByTestId("send-card-quiet");
    const hide = card.getByText("Hide the old words");
    const middle = async (of: typeof main) => {
      const box = (await of.boundingBox())!;
      return box.y + box.height / 2;
    };
    const withOldLines = async (lines: number) => {
      const old = Array.from({ length: lines }, (_none, at) => `old ${at}\n`).join("");
      const { id } = await ask(agent.agentId, { to: null, their_words: null, text: `First\n${old}Last` });
      await revise(agent.agentId, id, "First\nLast");
      await card.getByText("Show the old words").click();
      await page.waitForTimeout(1500);
      await expect(main).toBeEnabled();
      return id;
    };
    await page.goto("/needs-you");
    const probe = await withOldLines(1);
    const lines = Math.round(((await middle(main)) - (await middle(hide))) / 21);
    await post("/cancel", agent.agentId, { id: probe });
    await expect(card).toHaveCount(0);

    // As many old lines as bring the button to where the link was.
    const id = await withOldLines(lines);
    const link = (await hide.boundingBox())!;
    // On his phone the link stands over "Don't post".
    const button = (await quiet.boundingBox())!;
    await page.screenshot({ path: path.resolve(__dirname, "../../test-results/pictures/shorter-before.png") });
    const spot = [Math.max(link.x, button.x) + 8, link.y + link.height / 2] as const;
    expect(spot[0]).toBeLessThan(link.x + link.width);
    await page.mouse.click(...spot);
    await page.waitForTimeout(150);
    await page.mouse.click(...spot);
    await page.waitForTimeout(1500);
    expect((await state(agent.agentId, id)).state).toBe("waiting");
    const moved = (await quiet.boundingBox())!;
    expect(moved.y).toBeLessThan(spot[1]);
    expect(moved.y + moved.height).toBeGreaterThan(spot[1]);
  });
});
