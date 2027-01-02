import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { awaitAssistantMessage, expectAgentIdle } from "../support/helpers/agent-stream";
import {
  agentStopButton,
  expectComposerText,
  expectComposerVisible,
  fillComposerDraft,
} from "../support/helpers/composer";
import {
  closeQueue,
  editQueuedMessageButton,
  expectDeliveredOnce,
  expectQueued,
  expectQueueEmpty,
  openQueue,
  queuedRow,
  queuePausedNotice,
} from "../support/helpers/composer-queue";
import {
  openAgentChat,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

/** Set it to keep a picture of each state, dark and light. */
const SHOTS_DIR = process.env.COMPACT_SHOTS_DIR;
const NEXT = "Then write the summary";
const EDITED = "Then write the short summary";

interface MockCompaction {
  ms: number;
  preTokens?: number;
  postTokens?: number;
  error?: string;
}

function compactionLine(page: Page, phase: string): Locator {
  return page.getByTestId(`compaction-line-${phase}`);
}

/** The open queue says why nothing goes out. */
async function expectWaitsForCompaction(page: Page, text: string): Promise<void> {
  await openQueue(page);
  await expect(page.getByText("Sends when compacting is done", { exact: true })).toBeVisible();
  await expect(queuedRow(page, text)).toBeVisible();
}

async function press(target: Locator, touch: boolean): Promise<void> {
  if (touch) await target.tap();
  else await target.click();
}

async function send(
  page: Page,
  text: string,
  touch: boolean,
  button = "Send message",
): Promise<void> {
  await fillComposerDraft(page, text);
  await press(page.getByRole("button", { name: button, exact: true }), touch);
  await expectComposerText(page, "");
}

/** While the chat compacts, the send button says what it does: the message waits. */
function sendToWait(page: Page, text: string, touch: boolean): Promise<void> {
  return send(page, text, touch, "Queue message");
}

async function openChat(page: Page, compactions: MockCompaction[]): Promise<MockAgentWorkspace> {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "agent-compaction-",
    title: "Compaction",
    initialPrompt: "Read the two notes",
    featureValues: {
      mockAssistantResponse: "Both notes say the same thing: ship the smaller plan first.",
      mockCompactions: compactions,
    },
  });
  await openAgentChat(page, agent);
  await expectComposerVisible(page);
  await awaitAssistantMessage(page, "ship the smaller plan first");
  await expectAgentIdle(page);
  return agent;
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  const width = page.viewportSize()?.width;
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}-${width}-${colorScheme}.png`) });
  }
}

for (const screen of [
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "desktop", viewport: { width: 1440, height: 900 }, touch: false },
]) {
  const { touch } = screen;
  test.describe(`Compacting a chat on a ${screen.name}`, () => {
    test.use({ viewport: screen.viewport, isMobile: touch, hasTouch: touch });

    test("one line counts, a message sent meanwhile waits, then goes by itself", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const agent = await openChat(page, [{ ms: 21_000, preTokens: 248_000, postTokens: 21_000 }]);
      try {
        await send(page, "/compact", touch);
        const running = compactionLine(page, "running");
        await expect(running).toContainText("Compacting...");
        await expect(running.getByTestId("compaction-elapsed")).toHaveText(/^[1-9]\d*s$/);
        await expect(page.getByTestId("user-message").filter({ hasText: "/compact" })).toHaveCount(
          0,
        );
        await expect(page.getByTestId("turn-working-indicator")).toHaveCount(0);
        await expect(agentStopButton(page)).toBeVisible();
        await shoot(page, "1-compacting");

        await sendToWait(page, NEXT, touch);
        await expectWaitsForCompaction(page, NEXT);
        await expect(running).toBeVisible();
        await shoot(page, "2-waiting");

        await press(editQueuedMessageButton(page, NEXT), touch);
        await expectComposerText(page, NEXT);
        await expectQueueEmpty(page);
        await sendToWait(page, EDITED, touch);
        await expectWaitsForCompaction(page, EDITED);
        await closeQueue(page);

        const done = compactionLine(page, "done");
        await expect(done).toHaveText(/^Context compacted · 248K to 21K tokens · 2\ds$/, {
          timeout: 40_000,
        });
        await expectDeliveredOnce(page, EDITED);
        await expectQueueEmpty(page);
        await expectAgentIdle(page);
        await expect(done).toHaveCount(1);
        await shoot(page, "3-done");
      } finally {
        await agent.cleanup();
      }
    });

    test("the line itself says why it failed", async ({ page }) => {
      const agent = await openChat(page, [{ ms: 500, error: "Nothing to compact yet" }]);
      try {
        await send(page, "/compact keep the plan", touch);
        await expect(compactionLine(page, "failed")).toHaveText(
          "Couldn't compact: Nothing to compact yet",
        );
        await expectAgentIdle(page);
        await expect(page.getByText(/\[Error\]|Failed to compact|Context compacted/)).toHaveCount(
          0,
        );
        // The words after the command are the user's own.
        await expect(
          page.getByTestId("user-message").filter({ hasText: "/compact keep the plan" }),
        ).toHaveCount(1);
        await shoot(page, "4-failed");
      } finally {
        await agent.cleanup();
      }
    });

    test("Stop ends it and keeps the waiting message", async ({ page }) => {
      test.setTimeout(90_000);
      const agent = await openChat(page, [{ ms: 600_000 }]);
      try {
        await send(page, "/compact", touch);
        await expect(compactionLine(page, "running")).toBeVisible();
        await sendToWait(page, NEXT, touch);
        await expectWaitsForCompaction(page, NEXT);
        await closeQueue(page);

        // A press this soon after Send may be the second half of a double tap, and Stop ignores it.
        await page.waitForTimeout(700);
        await press(agentStopButton(page), touch);
        await expect(compactionLine(page, "stopped")).toHaveText("Compacting stopped");
        await expect(queuePausedNotice(page)).toBeVisible();
        await expectQueued(page, NEXT);
        await expectAgentIdle(page);
        await shoot(page, "5-stopped");

        await page.reload();
        await expect(compactionLine(page, "stopped")).toBeVisible({ timeout: 30_000 });
        await expect(compactionLine(page, "running")).toHaveCount(0);
      } finally {
        await agent.cleanup();
      }
    });

    test("Send now stops it and sends the message", async ({ page }) => {
      test.setTimeout(90_000);
      const agent = await openChat(page, [{ ms: 600_000 }]);
      try {
        await send(page, "/compact", touch);
        await expect(compactionLine(page, "running")).toBeVisible();
        await sendToWait(page, NEXT, touch);
        await expectWaitsForCompaction(page, NEXT);

        const row = queuedRow(page, NEXT);
        await press(
          row.getByRole("button", { name: "Send queued message now", exact: true }),
          touch,
        );
        await expect(compactionLine(page, "stopped")).toBeVisible();
        await expectDeliveredOnce(page, NEXT);
        await expectQueueEmpty(page);
      } finally {
        await agent.cleanup();
      }
    });

    test("a compaction in the middle of an answer uses the same line and is not its end", async ({
      page,
    }) => {
      const agent = await openChat(page, [{ ms: 6_000, preTokens: 248_000 }]);
      try {
        await send(page, "Compact in the middle of the answer.", touch);
        await expect(compactionLine(page, "running")).toBeVisible();
        await expect(page.getByTestId("turn-working-indicator")).toHaveCount(0);
        await expect(agentStopButton(page)).toBeVisible();
        await shoot(page, "6-in-an-answer");

        await expect(compactionLine(page, "done")).toHaveText(
          /^Context compacted · from 248K tokens · \d+s$/,
          { timeout: 20_000 },
        );
        await awaitAssistantMessage(page, "the answer went on after the compaction");
        await expectAgentIdle(page);
        await shoot(page, "7-after-an-answer");
      } finally {
        await agent.cleanup();
      }
    });
  });
}
