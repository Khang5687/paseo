// Throwaway: pictures of the queue's pill and its list.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { composerLocator, expectComposerVisible, submitMessageWithButton } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace, type MockAgentWorkspace } from "../support/helpers/mock-agent";
import { closeSheet } from "../support/helpers/sheet";

const PHONE = { width: 360, height: 792 };
const SCREENS = {
  phone: PHONE,
  "ipad-tall": { width: 820, height: 1180 },
  "ipad-wide": { width: 1180, height: 820 },
  mac: { width: 1440, height: 900 },
};
const DIR = path.resolve(__dirname, "../../test-results/pictures");
const pill = (page: Page) => page.getByTestId(/^composer-queue-(notes-)?pill$/);
const panel = (page: Page) => page.getByTestId("composer-queue-panel");

test.describe.configure({ mode: "parallel", timeout: 420_000 });

async function shoot(page: Page, name: string, schemes: ("light" | "dark")[] = ["light", "dark"]) {
  await mkdir(DIR, { recursive: true });
  for (const colorScheme of schemes) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(DIR, `${name}-${colorScheme}.png`) });
  }
}

async function textSize(page: Page, ui: number, content: number) {
  await page.evaluate(
    ([uiBaseFontSize, contentFontSize]) => {
      const key = "@paseo:app-settings";
      const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...kept, uiBaseFontSize, contentFontSize }));
    },
    [ui, content],
  );
}

const QUESTION = [
  "The change is ready to go out on XDA. One thing before I go on.",
  "",
  "❓ **Q12** - **Second post**: do I also change the first post?",
  "",
  "➡️ My pick: I change both posts so they say the same.",
].join("\n");

const note = (n: number) =>
  `<system-agent-home kind="script">\nFrom the post card: The change to his post on XDA ("Throwback32 build ${n}") is out. The link is in the post file.\n</system-agent-home>`;

async function openChat(page: Page, size: { width: number; height: number }) {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "queue-pill-",
    title: "Throwback32",
    initialPrompt: "Post the change on XDA.",
    featureValues: { mockAssistantResponses: [QUESTION] },
  });
  await agent.client.waitForFinish(agent.agentId, 30_000);
  await page.setViewportSize(size);
  await openAgentRoute(page, agent);
  await expectComposerVisible(page);
  await textSize(page, 15, 16);
  await page.reload();
  await expectComposerVisible(page);
  return agent;
}

const queue = (agent: MockAgentWorkspace, text: string) =>
  agent.client.sendAgentMessage(agent.agentId, text, { activeTurnBehavior: "queue" });

async function run(agent: MockAgentWorkspace) {
  await agent.client.sendAgentMessage(agent.agentId, "Hold a running shell tool call for 400000ms");
  await agent.client.waitForAgentUpsert(agent.agentId, (s) => s.status === "running", 15_000);
}

async function open(page: Page) {
  await pill(page).click();
  await expect(panel(page)).toBeVisible();
  await page.waitForTimeout(700);
}

async function close(page: Page) {
  await page.mouse.click(2, 2);
  await expect(panel(page)).toBeHidden();
}

async function art(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1600;
    const c = canvas.getContext("2d")!;
    const sky = c.createLinearGradient(0, 0, 0, 1600);
    sky.addColorStop(0, "#ffd36b");
    sky.addColorStop(0.5, "#ff7eb0");
    sky.addColorStop(1, "#5fd0ff");
    c.fillStyle = sky;
    c.fillRect(0, 0, 1080, 1600);
    c.fillStyle = "rgba(255,255,255,.8)";
    for (let i = 0; i < 12; i += 1) c.fillRect(i * 96, 700 + (i % 3) * 90, 60, 900);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  await page.goto("/settings");
  const sidebar = page.getByTestId("settings-sidebar");
  await expect(sidebar).toBeVisible({ timeout: 60_000 });
  await sidebar.getByRole("button", { name: "Appearance", exact: true }).click();
  const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
  await page.getByTestId("settings-background-add").click();
  await (await chooser).setFiles({ name: "a.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") });
  await expect(page.getByTestId("settings-background-undo")).toBeVisible({ timeout: 15_000 });
}

test("his exact case: two notes, a question, a side topic", async ({ page }) => {
  const agent = await openChat(page, PHONE);
  try {
    await submitMessageWithButton(page, "/btw what is left?");
    await expect(page.getByTestId("btw-panel")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("btw-answering")).toHaveCount(0, { timeout: 60_000 });
    await closeSheet(page, "By the way");
    await run(agent);
    await queue(agent, note(1));
    await queue(agent, note(2));
    await expect(pill(page)).toHaveText("2 notes", { timeout: 10_000 });
    await shoot(page, "01-his-case");
    await page.getByTestId("composer-track-scroll").evaluate((row) => (row.scrollLeft = 9999));
    await shoot(page, "02-his-case-row-end");
    await open(page);
    await shoot(page, "03-his-case-notes-open");
    await page.getByTestId(/^composer-queue-menu-/).first().click();
    await shoot(page, "04-note-menu", ["dark"]);
    await close(page);
    await queue(agent, "Also tell them the battery fix is in this build.");
    await expect(pill(page)).toHaveText("1 queued");
    await page.getByTestId("composer-track-scroll").evaluate((row) => (row.scrollLeft = 0));
    await shoot(page, "05-one-of-his-beside-others");
    await art(page);
    await openAgentRoute(page, agent);
    await expect(pill(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await shoot(page, "06-background-picture");
    await open(page);
    await shoot(page, "07-background-picture-open");
  } finally {
    await agent.cleanup();
  }
});

for (const [screen, size] of Object.entries(SCREENS)) test.describe(screen, () => {
  if (screen !== "mac") test.use({ isMobile: true, hasTouch: true });
  test(`the queue on ${screen}`, async ({ page }) => {
    const agent = await openChat(page, size);
    try {
      await run(agent);
      await queue(agent, "Also tell them the battery fix is in this build.");
      await expect(pill(page)).toBeVisible({ timeout: 10_000 });
      await shoot(page, `10-${screen}-one`);
      await queue(agent, "Then check the links in the first post and fix the ones that point at the old build, please, all of them.");
      await queue(agent, "Last: make a short changelog.");
      await queue(agent, note(1));
      await queue(agent, note(2));
      await expect(pill(page)).toHaveText("3 queued");
      await shoot(page, `11-${screen}-three`);
      await open(page);
      await expect(page.getByTestId("composer-queue-notes")).toBeVisible();
      if (screen === "mac") await page.getByRole("listitem").nth(1).hover();
      await shoot(page, `12-${screen}-open`);
      await page.getByTestId(/^composer-queue-menu-/).nth(1).click();
      await shoot(page, `13-${screen}-row-menu`);
      await close(page);
      await open(page);
      await page.getByTestId("composer-queue-pause-toggle").click();
      await expect(pill(page)).toHaveText("Paused · 3");
      await shoot(page, `14-${screen}-paused-open`);
      await close(page);
      await shoot(page, `15-${screen}-paused`);
      if (screen === "phone") {
        await page.setViewportSize({ width: 360, height: 492 });
        await composerLocator(page).click();
        await shoot(page, "16-phone-keyboard-room");
        await open(page);
        await shoot(page, "17-phone-short-open", ["dark"]);
        await close(page);
        await page.setViewportSize(PHONE);
        await textSize(page, 18, 18);
        await page.reload();
        await expect(pill(page)).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(1000);
        await shoot(page, "18-phone-text18");
        await open(page);
        await shoot(page, "19-phone-text18-open");
      } else if (screen === "mac") {
        await art(page);
        await openAgentRoute(page, agent);
        await expect(pill(page)).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(1500);
        await shoot(page, "20-mac-background-picture");
        await open(page);
        await shoot(page, "21-mac-background-picture-open");
      }
    } finally {
      await agent.cleanup();
    }
  });
});
