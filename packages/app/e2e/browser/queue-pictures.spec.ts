// Throwaway: pictures of the queue's pill and its list.
import { mkdir } from "node:fs/promises";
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

const THREE = (page: Page) => expect(pill(page)).toContainText(/3/, { timeout: 30_000 });

for (const [name, size] of [["phone", { width: 360, height: 792 }], ["mac", { width: 1280, height: 800 }]] as const) {
  test(`a queue that could not go out on ${name}`, async ({ page }) => {
    const agent = await openChat(page, size);
    try {
      await agent.client.sendAgentMessage(agent.agentId, "Hold a running shell tool call for 12000ms");
      await agent.client.waitForAgentUpsert(agent.agentId, (s) => s.status === "running", 15_000);
      await queue(agent, "Then build it. LIMIT");
      await queue(agent, "Also tell them the battery fix is in this build. LIMIT");
      await queue(agent, "And send me the link. LIMIT");
      await THREE(page);
      await expect(pill(page)).toContainText("Not sent", { timeout: 60_000 });
      await page.waitForTimeout(1500);
      await shoot(page, `not-sent-${name}`);
      await open(page);
      await shoot(page, `not-sent-${name}-open`);
      await page.getByTestId("composer-queue-pause-toggle").click();
      await expect(page.getByTestId("user-message")).toHaveCount(5, { timeout: 30_000 });
      await page.waitForTimeout(4000);
      await shoot(page, `resumed-${name}`, ["light"]);
      if (name === "phone") {
        await textSize(page, 18, 18);
        await page.reload();
        await page.waitForTimeout(3000);
        await shoot(page, "resumed-phone-18", ["light"]);
      }
    } finally {
      await agent.cleanup();
    }
  });
}
