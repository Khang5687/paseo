import { expect, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenter } from "../support/helpers/command-center";
import { composerLocator, expectComposerFocused } from "../support/helpers/composer";
import { questionsReply } from "../support/helpers/control-board-chats";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

function workspaceKey(workspaceId: string): string {
  return `${getServerId()}:${workspaceId}`;
}

async function expectWorkspaceOpen(page: Page, workspaceId: string): Promise<void> {
  await expect.poll(() => page.url(), { timeout: 30_000 }).toContain(`/workspace/${workspaceId}`);
}

async function openWorkspaceRow(page: Page, workspaceId: string): Promise<void> {
  await page.getByTestId(`sidebar-workspace-row-${workspaceKey(workspaceId)}`).click();
  await expectWorkspaceOpen(page, workspaceId);
}

async function startWaitingAgent(project: SeededWorkspace): Promise<void> {
  await project.client.createAgent({
    provider: "mock",
    cwd: project.repoPath,
    workspaceId: project.workspaceId,
    title: "Needs input agent",
    modeId: "load-test",
    model: "thirty-minute-stream",
    initialPrompt: "emit a synthetic plan approval",
  });
}

test.describe("Jump keys", () => {
  test.use({ viewport: { width: 1000, height: 800 } });

  test("Alt+J opens the workspace waiting on you in another project", async ({ page }) => {
    const waiting = await seedWorkspace({ repoPrefix: "jump-waiting-", title: "Waiting work" });
    const other = await seedWorkspace({ repoPrefix: "jump-other-", title: "Other work" });
    try {
      await startWaitingAgent(waiting);
      await gotoAppShell(page);
      await openWorkspaceRow(page, other.workspaceId);
      await expect
        .poll(
          async () => {
            await page.keyboard.press("Alt+J");
            return page.url();
          },
          { timeout: 30_000 },
        )
        .toContain(`/workspace/${waiting.workspaceId}`);
    } finally {
      await other.cleanup();
      await waiting.cleanup();
    }
  });

  test("Alt+J puts the keyboard in what waits, in the open chat first and then in the next", async ({
    page,
  }) => {
    const plan = await seedMockAgentWorkspace({
      repoPrefix: "jump-plan-",
      title: "Plan work",
      initialPrompt: "emit a synthetic plan approval",
    });
    const asks = await seedMockAgentWorkspace({
      repoPrefix: "jump-asks-",
      title: "Asking work",
      initialPrompt: "Plan the colors.",
      featureValues: {
        mockAssistantResponses: [
          questionsReply([
            { label: "Q700", title: "Color", pick: "blue" },
            { label: "Q701", title: "Font", pick: "serif" },
          ]),
          "Thanks.",
        ],
      },
    });
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
    const box = page.getByTestId("waiting-permission-box").filter({ visible: true });
    const firstAnswer = page.getByTestId("open-question-Q700-text");
    try {
      await openAgentRoute(page, plan);
      await expect(box).toBeVisible({ timeout: 30_000 });
      await composerLocator(page).filter({ visible: true }).click();
      await expectComposerFocused(page);

      // Held a moment too long, or an Enter after it: the box has no answer under the key.
      await page.keyboard.press("Alt+J");
      await expect(box).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(
        page.getByTestId("permission-plan-card").filter({ visible: true }),
      ).toBeVisible();
      await shot("jump-plan-box");

      await page.keyboard.press("Alt+J");
      await expectWorkspaceOpen(page, asks.workspaceId);
      await expect(firstAnswer).toBeFocused({ timeout: 30_000 });
      await shot("jump-first-answer");
      await page.keyboard.type("green");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("open-question-Q701-text")).toBeFocused();

      // On to the next chat, with the questions closed behind him.
      await page.keyboard.press("Alt+J");
      await expectWorkspaceOpen(page, plan.workspaceId);
      await expect(box).toBeFocused({ timeout: 30_000 });
      await expect(firstAnswer).toBeHidden();
      await expect(page.getByTestId("open-questions-panel")).toBeHidden();

      // The Command Center does the same.
      await composerLocator(page).filter({ visible: true }).click();
      const palette = await openCommandCenter(page);
      await page.keyboard.type("waits");
      await expect(palette.getByText("Go to what waits for me")).toBeVisible();
      await shot("jump-command-center");
      await page.keyboard.press("Enter");
      await expect(box).toBeFocused();
    } finally {
      await plan.cleanup();
      await asks.cleanup();
    }
  });

  test.describe("compact", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("the Next for you button opens the waiting workspace", async ({ page }) => {
      const waiting = await seedWorkspace({ repoPrefix: "jump-phone-", title: "Waiting work" });
      try {
        await startWaitingAgent(waiting);
        await gotoAppShell(page);
        await page.getByRole("button", { name: "Open menu", exact: true }).tap();
        const button = page.getByTestId("sidebar-next-waiting");
        await expect(button).toHaveText("Next for you · 1", { timeout: 30_000 });
        await page.screenshot({ path: test.info().outputPath("compact-next-waiting.png") });
        await button.tap();
        await expectWorkspaceOpen(page, waiting.workspaceId);
      } finally {
        await waiting.cleanup();
      }
    });
  });
});
