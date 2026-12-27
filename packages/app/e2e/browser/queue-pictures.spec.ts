// Throwaway: pictures of the queue's pill and its list.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { composerLocator, expectComposerVisible, submitMessageWithButton } from "../support/helpers/composer";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { openAgentRoute, seedMockAgentWorkspace, type MockAgentWorkspace } from "../support/helpers/mock-agent";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import { withInstalledDirectoryPlugins } from "../support/helpers/plugin-fixture";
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


const failure = (page: Page) => page.getByTestId("turn-failure");
const retry = (page: Page) => page.getByTestId("turn-failure-retry");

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


const BIG = "The file holiday-in-da-lat.jpg is 124 MB. The host takes files up to 100 MB.";
const alone = (page: Page) => page.getByTestId("composer-error").filter({ visible: true });

test.describe("phone", () => {
  test.use({ isMobile: true, hasTouch: true });
  test("a refused message", async ({ page }) => {
    const agent = await openChat(page, PHONE);
    try {
      await submitMessageWithButton(page, "Then build it. LIMIT");
      await expect(failure(page)).toBeVisible({ timeout: 30_000 });
      await expect(composerLocator(page)).toContainText("Then build it.");
      await page.waitForTimeout(1500);
      await expect(alone(page)).toHaveCount(0);
      await shoot(page, "D-refused");
      await page.getByRole("button", { name: /full ?screen/i }).first().click({ timeout: 3000 }).catch(() => console.log("no full screen button"));
      await page.waitForTimeout(800);
      await shoot(page, "D-refused-full", ["dark"]);
    } finally {
      await agent.cleanup();
    }
  });
  test("an error the chat does not show", async ({ page }) => {
    const gate = await installDaemonWebSocketGate(page);
    const agent = await openChat(page, PHONE);
    const refuse = () => gate.routeClientRequests((request) => (request.type === "send_agent_message_request" ? "refuse" : null), BIG);
    try {
      let route = refuse();
      await submitMessageWithButton(page, "Then build it.");
      await expect(alone(page)).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      await shoot(page, "D-other");
      await alone(page).getByText(BIG).tap();
      await page.waitForTimeout(500);
      await shoot(page, "D-other-open", ["dark"]);
      route.remove();
      await textSize(page, 18, 18);
      await art(page);
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      route = refuse();
      await composerLocator(page).fill("");
      await submitMessageWithButton(page, "Then build it.");
      await expect(alone(page)).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      await shoot(page, "D-other-18-art");
    } finally {
      gate.restore();
      await agent.cleanup();
    }
  });
});

test("on a computer", async ({ page }) => {
  const gate = await installDaemonWebSocketGate(page);
  const agent = await openChat(page, SCREENS.mac);
  try {
    await submitMessageWithButton(page, "Then build it. LIMIT");
    await expect(failure(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await expect(alone(page)).toHaveCount(0);
    await shoot(page, "D-mac-refused", ["dark"]);
    gate.routeClientRequests((request) => (request.type === "send_agent_message_request" ? "refuse" : null), BIG);
    await composerLocator(page).fill("");
    await submitMessageWithButton(page, "Then build it.");
    await expect(alone(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await shoot(page, "D-mac-other");
  } finally {
    gate.restore();
    await agent.cleanup();
  }
});
