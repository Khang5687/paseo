import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedMockAgentWorkspace, type MockAgentWorkspace } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

// Back and Forward on an iPad held sideways: through chats and the Board, the held list, and an
// archived chat that both step over. Driven by taps.

const QUESTION_REPLY = [
  "Before I go on.",
  "",
  "❓ **Q400** - **Alpha colors**: which one?",
  "",
  "➡️ blue",
].join("\n");

async function seedAskingChat(repoPrefix: string): Promise<MockAgentWorkspace> {
  const chat = await seedMockAgentWorkspace({
    repoPrefix,
    title: "Asking chat",
    initialPrompt: "Plan alpha.",
    featureValues: { mockAssistantResponses: [QUESTION_REPLY] },
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

async function expectChatOpen(page: Page, workspaceId: string): Promise<void> {
  await expect.poll(() => page.url(), { timeout: 30_000 }).toContain(`/workspace/${workspaceId}`);
}

async function openRow(page: Page, workspaceId: string): Promise<void> {
  await page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspaceId}`).tap();
  await expectChatOpen(page, workspaceId);
}

/** Each kept workspace has a header of its own; only one is on screen. */
function button(page: Page, name: "back" | "forward"): Locator {
  return page.locator(`[data-testid="visit-history-${name}"]:visible`);
}

async function hold(page: Page, target: Locator): Promise<void> {
  await target.tap({ trial: true });
  const box = await target.boundingBox();
  if (!box) throw new Error("the held button must be laid out");
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await page.waitForTimeout(900);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.use({ viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true });

test("Back and Forward move through chats and the Board and skip an archived chat", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const asking = await seedAskingChat("back-forward-asking-");
  const first = await seedWorkspace({ repoPrefix: "back-forward-first-", title: "First chat" });
  const gone = await seedWorkspace({ repoPrefix: "back-forward-gone-", title: "Gone chat" });
  try {
    await gotoAppShell(page);
    await openRow(page, first.workspaceId);
    await expect(button(page, "forward")).toBeDisabled();
    await openRow(page, gone.workspaceId);

    // Board, Open chat, Full chat, then Back to the Board; the Board's own Back still leaves it.
    await page.getByTestId("sidebar-board").tap();
    const askingOnBoard = page.getByTestId(`board-chat-${asking.workspaceId}`);
    await expect(askingOnBoard).toBeVisible({ timeout: 30_000 });
    await askingOnBoard
      .getByTestId(/^board-open-chat/)
      .first()
      .tap();
    await page.getByTestId("board-chat-full").tap();
    await expectChatOpen(page, asking.workspaceId);
    await button(page, "back").tap();
    await expect(askingOnBoard).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("board-back").tap();
    await expectChatOpen(page, asking.workspaceId);

    await hold(page, button(page, "back"));
    const list = page.getByTestId("visit-history-list");
    await expect(list.getByRole("menuitem")).toHaveText([/Board/, /Gone chat/, /First chat/]);
    await page.screenshot({ path: test.info().outputPath("back-list.png") });
    await list.getByRole("menuitem").filter({ hasText: "First chat" }).tap();
    await expectChatOpen(page, first.workspaceId);
    await expect(button(page, "back")).toBeDisabled();

    await gone.client.archiveWorkspace(gone.workspaceId);
    await expect(
      page.getByTestId(`sidebar-workspace-row-${getServerId()}:${gone.workspaceId}`),
    ).toHaveCount(0, { timeout: 30_000 });
    await button(page, "forward").tap();
    await expect(askingOnBoard).toBeVisible({ timeout: 30_000 });
  } finally {
    await gone.cleanup();
    await first.cleanup();
    await asking.cleanup();
  }
});

test("the docked sidebar's Next waiting button opens the waiting chat", async ({ page }) => {
  const asking = await seedAskingChat("back-forward-waiting-");
  const other = await seedWorkspace({ repoPrefix: "back-forward-other-", title: "Other chat" });
  try {
    await gotoAppShell(page);
    await openRow(page, other.workspaceId);
    await expect(page.getByTestId("sidebar-next-waiting")).toHaveText("Next waiting · 1", {
      timeout: 30_000,
    });
    await page.getByTestId("sidebar-next-waiting").tap();
    await expectChatOpen(page, asking.workspaceId);
  } finally {
    await other.cleanup();
    await asking.cleanup();
  }
});
