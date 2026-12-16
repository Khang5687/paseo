import type { Dialog, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { expectComposerVisible } from "../support/helpers/composer";
import {
  queuedRow,
  queuedRows,
  queuePausedNotice,
  queueThroughHost,
  seedAgentWithOpenTurn,
  type AgentWithOpenTurn,
} from "../support/helpers/composer-queue";
import { openAgentRoute } from "../support/helpers/mock-agent";

// Fork: reorder, pause/resume, clear and collapse on upstream's daemon queue, at phone width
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

/** Row texts on screen, top to bottom. Collapsed rows are not rendered. */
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

  test("reorders, pauses, collapses and clears the queue", async ({ page }) => {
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

      await test.step("past three messages the queue shows two rows until expanded", async () => {
        await queueThroughHost(agent, ["Third", "Fourth"]);
        const toggle = page.getByTestId("composer-queue-collapse-toggle");
        await expect(toggle).toHaveText("Show 2 more");
        await expectShownOrder(page, ["First", "Second"]);
        await toggle.tap();
        await expect(toggle).toHaveText("Show less");
        await expectShownOrder(page, ["First", "Second", "Third", "Fourth"]);
        await toggle.tap();
        await expect(queuedRow(page, "Third")).toHaveCount(0);
      });

      await test.step("clear asks first and empties the queue only when confirmed", async () => {
        await clearQueue(page, false);
        await expectHostQueue(agent, {
          held: false,
          texts: ["First", "Second", "Third", "Fourth"],
        });
        await clearQueue(page, true);
        await expect(queuedRows(page)).toHaveCount(0);
        await expectHostQueue(agent, { held: false, texts: [] });
      });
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
