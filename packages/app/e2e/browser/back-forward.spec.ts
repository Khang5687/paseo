import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { swipeTouchHorizontal } from "../support/helpers/settings";

// Back and Forward on an iPad held sideways: through chats, the Board and Needs you, the held list,
// and an archived chat that both step over. On a phone, the way back to Needs you. Driven by taps.

const QUESTION_REPLY = [
  "Before I go on.",
  "",
  "❓ **Q400** - **Alpha colors**: which one?",
  "",
  "➡️ blue",
].join("\n");

async function seedAskingChat(
  repoPrefix: string,
  title = "Asking chat",
): Promise<MockAgentWorkspace> {
  const chat = await seedMockAgentWorkspace({
    repoPrefix,
    title,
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

    // Board, Full chat, then Back to the Board; the Board's own Back still leaves it.
    await page.getByTestId("sidebar-board").tap();
    const askingOnBoard = page.getByTestId(`board-chat-${asking.workspaceId}`);
    await expect(askingOnBoard).toBeVisible({ timeout: 30_000 });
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

test("the docked sidebar's Next for you button opens the waiting chat", async ({ page }) => {
  const asking = await seedAskingChat("back-forward-waiting-");
  const other = await seedWorkspace({ repoPrefix: "back-forward-other-", title: "Other chat" });
  try {
    await gotoAppShell(page);
    await openRow(page, other.workspaceId);
    await expect(page.getByTestId("sidebar-next-waiting")).toHaveText("Next for you · 1", {
      timeout: 30_000,
    });
    await page.getByTestId("sidebar-next-waiting").tap();
    await expectChatOpen(page, asking.workspaceId);
  } finally {
    await other.cleanup();
    await asking.cleanup();
  }
});

/** Fills Needs you, so the last chat is far below the first screen. */
async function seedAskingChats(count: number): Promise<MockAgentWorkspace[]> {
  const chats: MockAgentWorkspace[] = [];
  for (let index = 0; index < count; index += 1) {
    chats.push(await seedAskingChat(`back-needs-you-${index}-`, `Asking chat ${index}`));
  }
  return chats;
}

/** Opens the last chat from Needs you, by tapping. Returns where its card stood on the page. */
async function openLastFromNeedsYou(page: Page, last: MockAgentWorkspace): Promise<number> {
  const openChat = page.getByTestId(`needs-you-open-${last.workspaceId}`);
  await openChat.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("needs-you-before.png") });
  const top = await cardTop(page, last);
  await openChat.tap();
  await expectChatOpen(page, last.workspaceId);
  return top;
}

async function cardTop(page: Page, chat: MockAgentWorkspace): Promise<number> {
  const box = await page.getByTestId(`needs-you-chat-${chat.workspaceId}`).boundingBox();
  if (!box) throw new Error("the card must be laid out");
  return Math.round(box.y);
}

test("Back in a chat opened from Needs you goes back to the same card there", async ({ page }) => {
  test.setTimeout(120_000);
  const chats = await seedAskingChats(4);
  const [first, last] = [chats[0]!, chats.at(-1)!];
  try {
    await gotoAppShell(page);
    await openRow(page, first.workspaceId);
    await page.getByTestId("sidebar-project-rail-needs-you").tap();
    const top = await openLastFromNeedsYou(page, last);
    await page.screenshot({ path: test.info().outputPath("chat-from-needs-you.png") });

    await button(page, "back").tap();
    await expect(page.getByTestId("needs-you-screen")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => cardTop(page, last)).toBe(top);
    await page.screenshot({ path: test.info().outputPath("needs-you-back.png") });

    await button(page, "back").tap();
    await expectChatOpen(page, first.workspaceId);
    await button(page, "forward").tap();
    await expect(page.getByTestId("needs-you-screen")).toBeVisible({ timeout: 30_000 });
  } finally {
    for (const chat of chats) await chat.cleanup();
  }
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("a chat opened from Needs you has a key back to it, another chat has none", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const chats = await seedAskingChats(3);
    const [first, last] = [chats[0]!, chats.at(-1)!];
    const backKey = page.locator('[data-testid="workspace-back-to-needs-you"]:visible');
    try {
      await openAgentRoute(page, first);
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await expect(backKey).toHaveCount(0);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await page.getByTestId("sidebar-project-chip-needs-you").tap();
      const top = await openLastFromNeedsYou(page, last);
      await expect(backKey).toBeVisible();
      // It takes the menu button's place, so the title keeps its room. A swipe still opens the
      // sidebar.
      await expect(page.locator('[data-testid="menu-button"]:visible')).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("phone-chat-from-needs-you.png") });
      const sidebarChip = page.getByTestId("sidebar-project-chip-needs-you");
      await swipeTouchHorizontal(page, { startX: 8, endX: 300 });
      await expect(sidebarChip).toBeInViewport();
      await swipeTouchHorizontal(page, { startX: 320, endX: 20 });
      await expect(sidebarChip).not.toBeInViewport();

      await backKey.tap();
      await expect(page.getByTestId("needs-you-screen")).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => cardTop(page, last)).toBe(top);
      await page.screenshot({ path: test.info().outputPath("phone-needs-you-back.png") });
    } finally {
      for (const chat of chats) await chat.cleanup();
    }
  });
});
