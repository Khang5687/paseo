import { expect, test, type Page } from "../support/fixtures";
import { openCommandCenter, commandCenterSection } from "../support/helpers/command-center";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/145.0 Safari/537.36",
});

const PADDING = Array.from({ length: 60 }, (_, index) => `padding${index}`).join(" ");
const RESPONSE = Array.from({ length: 6 }, (_, index) => `Paragraph ${index}. ${PADDING}`).join(
  "\n\n",
);

function chatFindMarks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const texts: string[] = [];
    for (const [name, highlight] of CSS.highlights.entries()) {
      if (!name.startsWith("paseo-chat-find-")) continue;
      for (const range of highlight) texts.push(range.toString());
    }
    return texts;
  });
}

function messageRow(page: Page, agent: MockAgentWorkspace) {
  return page
    .getByTestId("command-center-results")
    .getByTestId(new RegExp(`^command-center-message-.*:${agent.agentId}$`));
}

async function seedChats(): Promise<{ target: MockAgentWorkspace; other: MockAgentWorkspace }> {
  const target = await seedMockAgentWorkspace({
    repoPrefix: "message-search-target-",
    title: "Ticket triage",
    initialPrompt: "Open the libredesk ticket for the refund",
    featureValues: { mockAssistantResponse: RESPONSE },
  });
  const other = await seedMockAgentWorkspace({
    repoPrefix: "message-search-other-",
    title: "Unrelated chat",
    initialPrompt: "Say hello",
    featureValues: { mockAssistantResponse: "Hello there." },
  });
  await target.client.waitForFinish(target.agentId, 15_000);
  // Later turns push the matching prompt far above the bottom of the chat.
  for (let index = 0; index < 8; index++) {
    const prompt = index === 7 ? "Close the libredesk ticket" : `Prompt number ${index}`;
    await target.client.sendAgentMessage(target.agentId, prompt);
    await target.client.waitForFinish(target.agentId, 15_000);
  }
  await other.client.waitForFinish(other.agentId, 15_000);
  return { target, other };
}

test("Cmd+K finds a word inside a chat and jumps to the message with the word marked", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { target, other } = await seedChats();
  try {
    await openAgentRoute(page, other);
    const panel = await openCommandCenter(page);
    await panel.getByTestId("command-center-input").fill("desk");

    await expect(commandCenterSection(panel, "Messages")).toBeVisible({ timeout: 30_000 });
    const row = messageRow(page, target);
    await expect(row).toBeVisible();
    await expect(row.getByTestId("command-center-message-snippet")).toContainText("libredesk");
    await expect(row.getByTestId("command-center-message-more")).toHaveText("+1 more match");

    await row.click();
    await expect(panel).not.toBeVisible();
    await expect(page).toHaveURL(new RegExp(target.workspaceId));
    // The best matching message is shown and marked, with no find bar.
    await expect.poll(() => chatFindMarks(page), { timeout: 15_000 }).toEqual(["desk"]);
    await expect(page.getByRole("textbox", { name: "Find in this chat", exact: true })).toHaveCount(
      0,
    );
    // The mark fades away on its own.
    await expect.poll(() => chatFindMarks(page), { timeout: 10_000 }).toEqual([]);
  } finally {
    await target.cleanup();
    await other.cleanup();
  }
});

test("See all lists matching chats under filter chips, and +N opens find on the query", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { target, other } = await seedChats();
  try {
    await openAgentRoute(page, other);
    const panel = await openCommandCenter(page);
    await panel.getByTestId("command-center-input").fill("libredesk");
    await panel.getByRole("button", { name: /^See all matching chats/ }).click();

    await expect(panel.getByTestId("message-search-chips")).toBeVisible();
    await expect(panel.getByTestId("command-center-input")).toHaveValue("libredesk");
    await expect(messageRow(page, target)).toBeVisible({ timeout: 30_000 });

    // Only archived chats: the live chat leaves the list.
    await panel.getByTestId("message-search-chip-archived").click();
    await page.getByTestId("message-search-archived-only").click();
    await expect(panel.getByTestId("message-search-chip-archived")).toHaveText(/Only archived/);
    await expect(messageRow(page, target)).toHaveCount(0);

    await panel.getByTestId("message-search-chip-archived").click();
    await page.getByTestId("message-search-archived-show").click();
    const row = messageRow(page, target);
    await expect(row).toBeVisible({ timeout: 30_000 });

    await row.getByTestId("command-center-message-more").click();
    await expect(panel).not.toBeVisible();
    const find = page.getByRole("textbox", { name: "Find in this chat", exact: true });
    await expect(find).toHaveValue("libredesk");
    await expect(page.getByRole("status", { name: "Find matches" })).toHaveText(/of 2$/, {
      timeout: 15_000,
    });
  } finally {
    await target.cleanup();
    await other.cleanup();
  }
});
