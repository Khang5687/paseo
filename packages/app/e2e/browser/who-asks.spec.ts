import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenterWithShortcut } from "../support/helpers/command-center";
import { composerLocator, expectComposerFocused } from "../support/helpers/composer";
import { openAgentChat, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openMobileAgentSidebar } from "../support/helpers/sidebar";

// A workspace with two chats: the one on screen is done, the one behind it asks. The row's mark
// has to say which chat that is and go there in one tap (docs/needs-you.md, "On the sidebar").

const ASKING_PURPLE = "rgb(168, 85, 247)";
const COMMAND_TEAL = "rgb(13, 148, 136)";
const MIN_TOUCH_TARGET = 44;

const LONG_ANSWER = Array.from({ length: 60 }, (_, index) => `Finding ${index + 1}.`).join("\n\n");
const QUESTION_REPLY = [
  LONG_ANSWER,
  "",
  "❓ **Q24** - **Icons**: round or square?",
  "",
  "➡️ square",
].join("\n");
const COMMAND_REPLY = [
  "The build is ready.",
  "",
  "C1: prints a hello line",
  "```bash",
  "echo hello-from-who-asks",
  "```",
  "",
  "Left to do:",
  "- **You:** run C1 (prints a hello line).",
].join("\n");

interface TwoChats {
  workspace: SeededWorkspace;
  shownId: string;
  askingId: string;
}

async function seedTwoChats(askingReply: string): Promise<TwoChats> {
  const workspace = await seedWorkspace({ repoPrefix: "who-asks-" });
  const createChat = async (title: string, reply: string) => {
    const chat = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title,
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Go.",
      featureValues: { mockAssistantResponses: [reply] },
    });
    await workspace.client.waitForFinish(chat.id, 30_000);
    return chat.id;
  };
  try {
    const askingId = await createChat("Tutorial helper", askingReply);
    const shownId = await createChat("School manager", "All done here.");
    return { workspace, shownId, askingId };
  } catch (error) {
    await workspace.cleanup();
    throw error;
  }
}

function rowPart(page: Page, chats: TwoChats, part: string): Locator {
  return page.getByTestId(`${part}-${getServerId()}:${chats.workspace.workspaceId}`);
}

async function openChat(page: Page, chats: TwoChats, agentId: string): Promise<void> {
  await openAgentChat(page, { workspaceId: chats.workspace.workspaceId, agentId });
}

test.describe("Which chat asks", () => {
  test.describe.configure({ timeout: 180_000 });

  test.describe("wide", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("the row names the chat behind the open one, its tab has the mark, one click goes there", async ({
      page,
    }) => {
      const chats = await seedTwoChats(QUESTION_REPLY);
      try {
        await gotoAppShell(page);
        await openChat(page, chats, chats.askingId);
        await openChat(page, chats, chats.shownId);

        const row = rowPart(page, chats, "sidebar-workspace-row");
        const asker = rowPart(page, chats, "sidebar-workspace-asker");
        await expect(asker).toContainText("Tutorial helper", { timeout: 30_000 });
        await expect(asker).toContainText("asks you");
        await expect(row).toHaveAccessibleName(/Tutorial helper asks you/);

        const askingTab = page.getByTestId(`workspace-tab-agent_${chats.askingId}`);
        const tabMark = askingTab.getByTestId("status-icon-needs_input");
        await expect(tabMark.locator("svg")).toHaveCSS("fill", ASKING_PURPLE);
        const shownTab = page.getByTestId(`workspace-tab-agent_${chats.shownId}`);
        await expect(shownTab.getByTestId("status-icon-needs_input")).toHaveCount(0);

        // The rest of the row still opens what the workspace shows.
        await rowPart(page, chats, "sidebar-workspace-title").click();
        await expect(page.getByText("All done here.")).toBeInViewport();

        await asker.click();
        await expect(page.getByText("Finding 60.", { exact: true })).toBeInViewport();
        // The chat that gives the mark is on screen now.
        await expect(asker).toHaveCount(0);
        await expect(row.getByTestId("workspace-status-indicator-needs_input")).toBeVisible();
      } finally {
        await chats.workspace.cleanup();
      }
    });
  });

  test.describe("beside the row", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("the palette marks a waiting command teal, and Open chat on Needs you goes to it", async ({
      page,
    }) => {
      const chats = await seedTwoChats(COMMAND_REPLY);
      const rowKey = `${getServerId()}:${chats.workspace.workspaceId}`;
      try {
        await gotoAppShell(page);
        await openChat(page, chats, chats.shownId);
        await expect(rowPart(page, chats, "sidebar-workspace-asker")).toContainText(
          "has a command for you",
          { timeout: 30_000 },
        );

        await page.goto("/needs-you");
        const open = page.getByTestId(`needs-you-open-${chats.workspace.workspaceId}`);
        await expect(open).toBeVisible({ timeout: 30_000 });
        // The palette leaves out the workspace on screen, so it is opened from here.
        await openCommandCenterWithShortcut(page);
        const result = page.getByTestId(`command-center-workspace-${rowKey}`);
        await expect(result.getByTestId("status-icon-needs_command")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("command-center-panel")).toHaveCount(0);

        await open.click();
        await expect(page.getByText("The build is ready.")).toBeInViewport({ timeout: 30_000 });
      } finally {
        await chats.workspace.cleanup();
      }
    });
  });

  test.describe("Alt+J", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("goes to the command in another chat of the open workspace, ready to type", async ({
      page,
    }) => {
      const chats = await seedTwoChats(COMMAND_REPLY);
      try {
        await gotoAppShell(page);
        await openChat(page, chats, chats.shownId);
        await expect(rowPart(page, chats, "sidebar-workspace-asker")).toContainText(
          "has a command for you",
          { timeout: 30_000 },
        );

        await page.keyboard.press("Alt+J");
        await expect(page.getByText("The build is ready.")).toBeInViewport({ timeout: 30_000 });
        await expectComposerFocused(page);
      } finally {
        await chats.workspace.cleanup();
      }
    });

    test("two fast presses leave the keyboard in the message box of a chat without a box", async ({
      page,
    }) => {
      // It waits longer, so the first press goes to its box and the second one to the command.
      const plan = await seedMockAgentWorkspace({
        repoPrefix: "who-asks-plan-",
        title: "Plan work",
        initialPrompt: "emit a synthetic plan approval",
      });
      const chats = await seedTwoChats(COMMAND_REPLY);
      const other = await seedWorkspace({ repoPrefix: "who-asks-other-", title: "Other work" });
      const rowOf = (workspaceId: string) =>
        page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspaceId}`);
      try {
        await gotoAppShell(page);
        await openChat(page, chats, chats.askingId);
        await expect(page.getByText("The build is ready.")).toBeInViewport({ timeout: 30_000 });
        await rowOf(other.workspaceId).click();
        await expect(page).toHaveURL(new RegExp(`/workspace/${other.workspaceId}`));
        for (const waiting of [
          rowOf(plan.workspaceId).getByTestId("workspace-status-indicator-needs_input"),
          rowPart(page, chats, "sidebar-workspace-asker"),
        ]) {
          await expect(waiting).toBeVisible({ timeout: 30_000 });
        }

        await page.keyboard.press("Alt+J");
        await page.keyboard.press("Alt+J");
        await expect(page).toHaveURL(new RegExp(`/workspace/${chats.workspace.workspaceId}`));
        // Kept for the first chat's box, the keyboard would come only after 5 seconds.
        await expect(composerLocator(page).filter({ visible: true })).toBeFocused({
          timeout: 3_000,
        });
      } finally {
        await other.cleanup();
        await chats.workspace.cleanup();
        await plan.cleanup();
      }
    });
  });

  test.describe("phone", () => {
    test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

    test("a tap on the command mark opens the chat with the command", async ({ page }) => {
      const chats = await seedTwoChats(COMMAND_REPLY);
      try {
        await gotoAppShell(page);
        await openChat(page, chats, chats.shownId);
        await openMobileAgentSidebar(page);

        const asker = rowPart(page, chats, "sidebar-workspace-asker");
        await expect(asker).toContainText("has a command for you", { timeout: 30_000 });

        const mark = rowPart(page, chats, "sidebar-workspace-asker-mark");
        await expect(mark.locator("svg")).toHaveCSS("fill", COMMAND_TEAL);
        const target = await mark.boundingBox();
        const row = await rowPart(page, chats, "sidebar-workspace-row").boundingBox();
        if (!target || !row) throw new Error("the row is not laid out");
        expect(target.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET);
        expect(target.y).toBeGreaterThanOrEqual(row.y);
        expect(target.y + target.height).toBeLessThanOrEqual(row.y + row.height);

        await mark.tap();
        await expect(page.getByText("The build is ready.")).toBeInViewport({ timeout: 30_000 });

        await openChat(page, chats, chats.shownId);
        await page.getByTestId("workspace-tab-switcher-trigger").filter({ visible: true }).tap();
        const tabMark = page.getByTestId("status-icon-needs_command").filter({ visible: true });
        await expect(tabMark).toHaveCount(1);
      } finally {
        await chats.workspace.cleanup();
      }
    });

    test("Next for you goes to the command in another chat of the open workspace", async ({
      page,
    }) => {
      const chats = await seedTwoChats(COMMAND_REPLY);
      try {
        await gotoAppShell(page);
        await openChat(page, chats, chats.shownId);
        await openMobileAgentSidebar(page);

        const next = page.getByTestId("sidebar-next-waiting");
        await expect(next).toHaveText("Next for you · 1", { timeout: 30_000 });
        await page.screenshot({ path: test.info().outputPath("next-in-open-workspace.png") });
        await next.tap();
        await expect(page.getByText("The build is ready.")).toBeInViewport({ timeout: 30_000 });

        // Nothing off screen waits now.
        await openMobileAgentSidebar(page);
        await expect(next).toHaveCount(0);
      } finally {
        await chats.workspace.cleanup();
      }
    });

    test("Next for you opens the chat with the command, not the one shown last", async ({
      page,
    }) => {
      const chats = await seedTwoChats(COMMAND_REPLY);
      const other = await seedWorkspace({ repoPrefix: "who-asks-other-", title: "Other work" });
      try {
        await gotoAppShell(page);
        await openChat(page, chats, chats.shownId);
        await openMobileAgentSidebar(page);
        await page.getByTestId(`sidebar-workspace-row-${getServerId()}:${other.workspaceId}`).tap();
        await expect(page).toHaveURL(new RegExp(`/workspace/${other.workspaceId}`));

        await openMobileAgentSidebar(page);
        const next = page.getByTestId("sidebar-next-waiting");
        await expect(next).toHaveText("Next for you · 1", { timeout: 30_000 });
        await expect(page.getByTestId("sidebar-next-waiting-dot-needs_command")).toHaveCSS(
          "background-color",
          COMMAND_TEAL,
        );
        await next.tap();
        await expect(page.getByText("The build is ready.")).toBeInViewport({ timeout: 30_000 });
      } finally {
        await other.cleanup();
        await chats.workspace.cleanup();
      }
    });
  });
});
