import type { Dialog, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  configureComposerQueueSend,
  expectComposerVisible,
  fillComposerDraft,
  queueComposerWithButton,
} from "../support/helpers/composer";
import {
  closeQueue,
  expectQueueEmpty,
  openQueue,
  queuedRow,
  queuedRows,
  queuePausedNotice,
  queuePill,
  queueThroughHost,
  seedAgentWithOpenTurn,
  type AgentWithOpenTurn,
} from "../support/helpers/composer-queue";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// Fork: the pill, reorder, pause/resume and clear on upstream's daemon queue, at phone width
// and by tapping only; then the drag grip's hover rule at desktop width.

async function hostQueue(agent: AgentWithOpenTurn): Promise<{ held: boolean; texts: string[] }> {
  const { held, items } = await agent.client.listAgentQueue(agent.agentId);
  return { held, texts: items.map((item) => item.text) };
}

async function expectHostQueue(
  agent: AgentWithOpenTurn,
  expected: { held: boolean; texts: string[] },
): Promise<void> {
  await expect.poll(() => hostQueue(agent), { timeout: 10_000 }).toEqual(expected);
}

async function messageIdOf(agent: AgentWithOpenTurn, text: string): Promise<string> {
  const { items } = await agent.client.listAgentQueue(agent.agentId);
  const item = items.find((entry) => entry.text === text);
  if (!item) throw new Error(`"${text}" is not queued`);
  return item.id;
}

/** Row texts on screen, top to bottom. */
async function shownOrder(page: Page): Promise<string[]> {
  const rows = queuedRows(page);
  const shown: Array<{ text: string; y: number }> = [];
  for (let index = 0; index < (await rows.count()); index += 1) {
    const row = rows.nth(index);
    const box = await row.boundingBox();
    if (box) shown.push({ text: (await row.innerText()).split("\n")[0]!.trim(), y: box.y });
  }
  return shown.sort((a, b) => a.y - b.y).map((entry) => entry.text);
}

async function expectShownOrder(page: Page, expected: string[]): Promise<void> {
  await expect.poll(() => shownOrder(page)).toEqual(expected);
}

/** Taps Clear and answers its confirm. */
async function clearQueue(page: Page, confirm: boolean): Promise<void> {
  // A confirm blocks the page, so the answer is set up before the tap.
  page.once("dialog", confirm ? acceptDialog : dismissDialog);
  await page.getByTestId("composer-queue-clear").tap();
}

function acceptDialog(dialog: Dialog): void {
  void dialog.accept();
}

function dismissDialog(dialog: Dialog): void {
  void dialog.dismiss();
}

async function chooseRowAction(
  page: Page,
  agent: AgentWithOpenTurn,
  text: string,
  action: string,
): Promise<void> {
  await page.getByTestId(`composer-queue-menu-${await messageIdOf(agent, text)}`).tap();
  const item = page.getByRole("menuitem", { name: action, exact: true });
  await expect(item).toBeVisible();
  await item.tap();
  await expect(item).toBeHidden();
}

test.describe("Queue controls on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("reorders, pauses and clears the queue", async ({ page }) => {
    test.setTimeout(180_000);
    const agent = await seedAgentWithOpenTurn({
      repoPrefix: "queue-controls-",
      title: "Queue controls",
    });
    try {
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      await queueThroughHost(agent, ["First", "Second"]);

      await test.step("the queue shows a counted header in send order", async () => {
        await expect(queuePill(page)).toHaveText("2 queued");
        await openQueue(page);
        await expect(page.getByText("Queue · 2", { exact: true })).toBeVisible();
        await expectShownOrder(page, ["First", "Second"]);
      });

      await test.step("the drag grip shows without hover", async () => {
        await expect(dragGrip(page, await messageIdOf(agent, "First"))).toHaveCSS("opacity", "1");
      });

      await test.step("the row menu moves a message to the top and back down", async () => {
        await chooseRowAction(page, agent, "Second", "Move to top");
        await expectShownOrder(page, ["Second", "First"]);
        await expectHostQueue(agent, { held: false, texts: ["Second", "First"] });
        await chooseRowAction(page, agent, "Second", "Move down");
        await expectHostQueue(agent, { held: false, texts: ["First", "Second"] });
      });

      await test.step("pause holds the queue on the host and resume releases it", async () => {
        await page.getByTestId("composer-queue-pause-toggle").tap();
        await expect(queuePausedNotice(page)).toBeVisible();
        await expectHostQueue(agent, { held: true, texts: ["First", "Second"] });
        await page.getByTestId("composer-queue-pause-toggle").tap();
        await expect(queuePausedNotice(page)).toHaveCount(0);
        await expectHostQueue(agent, { held: false, texts: ["First", "Second"] });
      });

      await test.step("a longer queue takes no more room above the message box", async () => {
        await closeQueue(page);
        const { y } = (await queuePill(page).boundingBox())!;
        await queueThroughHost(agent, ["Third", "Fourth"]);
        await expect(queuePill(page)).toHaveText("4 queued");
        expect((await queuePill(page).boundingBox())!.y).toBe(y);
        await openQueue(page);
        await expectShownOrder(page, ["First", "Second", "Third", "Fourth"]);
      });

      await test.step("clear asks first and empties the queue only when confirmed", async () => {
        await clearQueue(page, false);
        await expectHostQueue(agent, {
          held: false,
          texts: ["First", "Second", "Third", "Fourth"],
        });
        await clearQueue(page, true);
        await expectQueueEmpty(page);
        await expectHostQueue(agent, { held: false, texts: [] });
      });
    } finally {
      await agent.cleanup();
    }
  });
});

test.describe("The last message in the queue, on a phone", () => {
  test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

  test("is said to be sent when the agent takes it", async ({ page }) => {
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "queue-sent-",
      title: "Queue sent",
      initialPrompt: "Post the change.",
    });
    try {
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await configureComposerQueueSend(page);
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      const messages = page.getByTestId("user-message");
      // Only a chat that is there sees the agent take a message.
      await expect(messages).toHaveCount(1);
      await agent.client.sendAgentMessage(
        agent.agentId,
        "Hold a running shell tool call for 8000ms",
      );
      await fillComposerDraft(page, "Taken");
      await queueComposerWithButton(page);
      await expect(queuePill(page)).toHaveText("Next: Taken");
      const emptied = page.getByTestId("composer-queue-emptied");
      await expect(emptied).toHaveText("Sent", { timeout: 30_000 });
      await expect(messages.filter({ hasText: "Taken" })).toHaveCount(1);
      await expect(emptied).toHaveCount(0);
    } finally {
      await agent.cleanup();
    }
  });
});

test.describe("A message the provider refused, on a phone", () => {
  test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

  test("is not in the chat while it waits, and once after Resume", async ({ page }) => {
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "queue-refused-",
      title: "Refused message",
      featureValues: { mockPromptRejections: 1 },
    });
    try {
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      await agent.client.sendAgentMessage(agent.agentId, "Refused once", {
        activeTurnBehavior: "queue",
      });
      const message = page.getByTestId("user-message").filter({ hasText: "Refused once" });
      await expect(queuePill(page)).toHaveText("Not sent · 1", { timeout: 30_000 });
      await expect(page.getByText(/could not go out: Requested mock prompt/)).toBeVisible();
      await expect(message).toHaveCount(0);

      await openQueue(page);
      await page.getByTestId("composer-queue-pause-toggle").tap();
      await expectQueueEmpty(page);
      await expect(message).toHaveCount(1);
    } finally {
      await agent.cleanup();
    }
  });
});

test.describe("The last message on a phone", () => {
  test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

  test("a double tap on Send now does not reach the Stop button behind the sheet", async ({
    page,
  }) => {
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "queue-last-",
      title: "Last message",
      model: "one-minute-stream",
      initialPrompt: "Keep running.",
    });
    try {
      await openAgentRoute(page, agent);
      await expect(page.getByTestId("turn-working-indicator")).toBeVisible({ timeout: 30_000 });
      await agent.client.sendAgentMessage(agent.agentId, "Only one", {
        activeTurnBehavior: "queue",
      });
      await openQueue(page);
      const sendNow = page.getByRole("button", { name: "Send queued message now" });
      // Waits until the sheet has stopped.
      await sendNow.tap({ trial: true });
      const { x, y, width, height } = (await sendNow.boundingBox())!;
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await expectQueueEmpty(page);
      await expect(page.getByTestId("user-message").filter({ hasText: "Only one" })).toBeVisible();
      await expect(page.getByTestId("turn-working-indicator")).toBeVisible();
      expect((await agent.client.fetchAgent({ agentId: agent.agentId }))?.agent.status).toBe(
        "running",
      );
    } finally {
      await agent.cleanup();
    }
  });
});

test.describe("Queue drag grip on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

  test("shows the grip only while the pointer is over its row", async ({ page }) => {
    const agent = await seedAgentWithOpenTurn({
      repoPrefix: "queue-grip-",
      title: "Queue grip",
    });
    try {
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      await queueThroughHost(agent, ["First", "Second"]);
      await openQueue(page);
      const first = dragGrip(page, await messageIdOf(agent, "First"));
      const second = dragGrip(page, await messageIdOf(agent, "Second"));

      await page.mouse.move(0, 0);
      await expect(first).toHaveCSS("opacity", "0");
      await expect(second).toHaveCSS("opacity", "0");

      await queuedRow(page, "First").hover();
      await expect(first).toHaveCSS("opacity", "1");
      await expect(second).toHaveCSS("opacity", "0");

      await page.mouse.move(0, 0);
      await expect(first).toHaveCSS("opacity", "0");
    } finally {
      await agent.cleanup();
    }
  });
});

function dragGrip(page: Page, messageId: string) {
  return page.getByTestId(`composer-queue-drag-${messageId}`);
}
