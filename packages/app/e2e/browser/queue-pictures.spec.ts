// Throwaway: pictures of the queue's pill and its list.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { composerLocator, expectComposerVisible, submitMessageWithButton } from "../support/helpers/composer";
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

test("a refused direct message", async ({ page }) => {
  const agent = await openChat(page, PHONE);
  try {
    await submitMessageWithButton(page, "Then build it. LIMIT");
    await expect(failure(page)).toBeVisible({ timeout: 30_000 });
    await expect(composerLocator(page)).toContainText("Then build it.");
    await expect(retry(page)).toHaveCount(0);
    await page.waitForTimeout(1500);
    await shoot(page, "C-refused");
    await textSize(page, 18, 18);
    await page.reload();
    await expect(failure(page)).toBeVisible({ timeout: 30_000 });
    await expect(composerLocator(page)).toContainText("Then build it.");
    await expect(retry(page)).toHaveCount(0);
    await page.waitForTimeout(1500);
    await shoot(page, "C-refused-18-reloaded");
  } finally {
    await agent.cleanup();
  }
});

test("a turn that broke off, tried again and refused", async ({ page }) => {
  const agent = await openChat(page, PHONE);
  try {
    await submitMessageWithButton(page, "Then build it. MIDWAY LIMIT");
    await expect(retry(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await shoot(page, "C-broke-off");
    await retry(page).click();
    await expect(composerLocator(page)).toContainText("Then build it.", { timeout: 30_000 });
    await expect(retry(page)).toHaveCount(0);
    await page.waitForTimeout(1500);
    await shoot(page, "C-broke-off-then-refused");
  } finally {
    await agent.cleanup();
  }
});
