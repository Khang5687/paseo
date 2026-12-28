import { expect, test } from "../support/fixtures";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

// The Watch column: on a big window, the other waiting chat is answered from the right side while
// the open chat stays put. A laptop window has no column.

async function seedWaitingChat(input: {
  name: string;
  label: string;
  title: string;
  pick: string;
}): Promise<MockAgentWorkspace> {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: `watch-column-${input.name}-`,
    title: `${input.name} chat`,
    initialPrompt: `Plan ${input.name}.`,
    featureValues: {
      mockAssistantResponses: [
        `Before I go on.\n\n❓ **${input.label}** - **${input.title}**: which one?\n\n➡️ ${input.pick}\n`,
        "Thanks.",
      ],
    },
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

test.describe("big window", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("answers another chat beside the open one, closes and comes back", async ({ page }) => {
    const open = await seedWaitingChat({
      name: "open",
      label: "Q200",
      title: "Open colors",
      pick: "blue",
    });
    const other = await seedWaitingChat({
      name: "other",
      label: "Q300",
      title: "Other layout",
      pick: "grid",
    });
    try {
      await openAgentRoute(page, open);
      const column = page.getByTestId("watch-column");
      const card = column.getByTestId(`needs-you-chat-${other.workspaceId}`);
      await expect(card).toBeVisible({ timeout: 30_000 });
      const box = await column.boundingBox();
      expect(box?.width).toBe(420);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBe(1920);

      // The open chat is one line; its questions are in the middle already.
      await expect(column.getByTestId(`watch-open-chat-${open.workspaceId}`)).toBeVisible();
      await expect(column.getByTestId(`needs-you-chat-${open.workspaceId}`)).toHaveCount(0);
      await expect(column.getByTestId("open-question-Q200")).toHaveCount(0);

      const openUrl = page.url();
      await card.getByTestId("open-question-Q300-pick").click();
      const send = column.getByTestId("needs-you-send");
      await expect(send).toContainText("Send 1 answer");
      await page.screenshot({ path: test.info().outputPath("watch-column.png") });
      await send.click();
      await expect(card).toHaveCount(0, { timeout: 30_000 });
      expect(page.url()).toBe(openUrl);
      await expect(
        page.getByTestId("user-message").filter({ hasText: "Plan open." }),
      ).toBeVisible();
      await expect(page.getByTestId("user-message").filter({ hasText: "Q300" })).toHaveCount(0);

      await column.getByTestId("watch-column-close").click();
      await expect(column).toHaveCount(0);
      await page.reload();
      await expect(page.getByTestId("user-message").filter({ hasText: "Plan open." })).toBeVisible({
        timeout: 30_000,
      });
      await expect(column).toHaveCount(0);

      await page.getByTestId("sidebar-project-rail-needs-you").click();
      await page.getByTestId("watch-column-show").click();
      await expect(column).toBeVisible();
      expect(page.url()).toBe(openUrl);

      // The answer reached the other chat, and only there.
      await openAgentRoute(page, other);
      await expect(page.getByTestId("user-message").filter({ hasText: "Q300" })).toContainText(
        'Q300 (Other layout) go with the agent\'s pick "grid"',
        { timeout: 30_000 },
      );
    } finally {
      await open.cleanup();
      await other.cleanup();
    }
  });
});

test.describe("laptop window", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("has no column", async ({ page }) => {
    const chat = await seedWaitingChat({
      name: "laptop",
      label: "Q400",
      title: "Laptop colors",
      pick: "red",
    });
    // The rail, whose count proves the waiting chats arrived, shows from two projects up.
    const other = await seedWaitingChat({
      name: "second",
      label: "Q500",
      title: "Second layout",
      pick: "list",
    });
    try {
      await openAgentRoute(page, chat);
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByTestId("sidebar-project-rail-needs-you").getByTestId("sidebar-needs-you-count"),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("watch-column")).toHaveCount(0);
    } finally {
      await chat.cleanup();
      await other.cleanup();
    }
  });
});
