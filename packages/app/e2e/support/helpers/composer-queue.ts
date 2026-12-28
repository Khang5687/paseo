import { expect, type Browser, type Locator, type Page } from "@playwright/test";
import { hideDeveloperToasts } from "../developer-ui.mjs";
import {
  agentStopButton,
  composerLocator,
  expectComposerText,
  fillComposerDraft,
  sendDraftToQueue,
} from "./composer";
import { openAgentRoute, seedMockAgentWorkspace, type MockAgentWorkspace } from "./mock-agent";

export interface AgentWithOpenTurn extends MockAgentWorkspace {
  /** Ends the open turn from outside the app, so it also works with every page closed. */
  finishTurn(): Promise<void>;
}

/**
 * A mock agent whose first turn stays open on a plan approval. The turn ends when the test
 * answers it, so nothing here depends on how long a stream runs.
 */
export async function seedAgentWithOpenTurn(input: {
  repoPrefix: string;
  title: string;
}): Promise<AgentWithOpenTurn> {
  const agent = await seedMockAgentWorkspace({
    ...input,
    initialPrompt: "Emit synthetic plan approval.",
  });
  await agent.client.waitForFinish(agent.agentId, 30_000);
  return {
    ...agent,
    async finishTurn() {
      const fetched = await agent.client.fetchAgent({ agentId: agent.agentId });
      const request = fetched?.agent.pendingPermissions[0];
      if (!request) throw new Error("The agent has no open turn to finish");
      await agent.client.respondToPermission(agent.agentId, request.id, { behavior: "allow" });
    },
  };
}

/** What stands above the message box: his messages, or the notes of others when he has none. */
export function queuePill(page: Page): Locator {
  return page.getByTestId(/^composer-queue-(notes-)?pill$/);
}

const queuePanel = (page: Page): Locator => page.getByTestId("composer-queue-panel");

/** The rows stand behind the pill, in a sheet on a phone and a popover on a wide window. */
export async function openQueue(page: Page): Promise<void> {
  if (await queuePanel(page).isVisible()) return;
  await queuePill(page).click();
  await expect(queuePanel(page)).toBeVisible();
}

export async function closeQueue(page: Page): Promise<void> {
  if (!(await queuePanel(page).isVisible())) return;
  await page.mouse.click(1, 1);
  await expect(queuePanel(page)).toBeHidden();
}

/** Rows of the open queue: his messages, then the notes for the agent. */
export function queuedRows(page: Page): Locator {
  return queuePanel(page).getByRole("listitem");
}

export function queuedRow(page: Page, text: string): Locator {
  return queuedRows(page).filter({ hasText: text });
}

/** Looks a message up in the queue and leaves the queue closed. */
export async function expectQueued(page: Page, text: string, contains = text): Promise<void> {
  await expect(queuePill(page)).toBeVisible({ timeout: 30_000 });
  await openQueue(page);
  await expect(queuedRow(page, text)).toContainText(contains);
  await closeQueue(page);
}

export async function expectQueueEmpty(page: Page): Promise<void> {
  await expect(queuePill(page)).toHaveCount(0);
}

export async function queueMessage(page: Page, text: string): Promise<void> {
  await closeQueue(page);
  await fillComposerDraft(page, text);
  await sendDraftToQueue(page);
  await expectComposerText(page, "");
  await expectQueued(page, text);
}

/**
 * A queued row shows before the host has the message, with its buttons off. Wait for the host
 * before another client queues, or that client's messages can land ahead of this one.
 */
export async function expectHostHasQueued(page: Page, text: string): Promise<void> {
  await openQueue(page);
  await expect(editQueuedMessageButton(page, text)).toBeEnabled();
  await closeQueue(page);
}

/** On a phone the message itself is the edit button, and Cancel is in the row's menu. */
const isPhone = (page: Page): boolean => page.viewportSize()!.width < 600;

export function editQueuedMessageButton(page: Page, text: string): Locator {
  const row = queuedRow(page, text);
  return isPhone(page)
    ? row.getByTestId(/^composer-queue-edit-/)
    : row.getByRole("button", { name: "Edit queued message", exact: true });
}

export async function editQueuedMessage(page: Page, text: string): Promise<void> {
  await openQueue(page);
  await editQueuedMessageButton(page, text).click();
}

export async function cancelQueuedMessage(page: Page, text: string): Promise<void> {
  await openQueue(page);
  const row = queuedRow(page, text);
  const name = "Cancel queued message";
  if (!isPhone(page)) {
    await row.getByRole("button", { name, exact: true }).click();
    return;
  }
  await row.getByTestId(/^composer-queue-menu-/).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function sendQueuedMessageNow(page: Page, text: string): Promise<void> {
  await openQueue(page);
  await queuedRow(page, text)
    .getByRole("button", { name: "Send queued message now", exact: true })
    .click();
}

/** The pill says so itself. */
export function queuePausedNotice(page: Page): Locator {
  return queuePill(page).filter({ hasText: /^Paused/ });
}

/** Queues through the host, for tests that need more rows than are worth typing. */
export async function queueThroughHost(agent: AgentWithOpenTurn, texts: string[]): Promise<void> {
  for (const text of texts) {
    await agent.client.sendAgentMessage(agent.agentId, text, { activeTurnBehavior: "queue" });
  }
}

/** Withdraws every currently queued message directly through the host. */
export async function withdrawQueuedMessagesOnHost(agent: AgentWithOpenTurn): Promise<void> {
  const { items } = await agent.client.listAgentQueue(agent.agentId);
  for (const item of items) {
    await agent.client.withdrawAgentQueueItem(agent.agentId, item.id);
  }
}

/** The composer input and Stop are both fully on screen. */
export async function expectComposerOnScreen(page: Page): Promise<void> {
  await expect(composerLocator(page)).toBeInViewport({ ratio: 1 });
  await expect(agentStopButton(page)).toBeInViewport({ ratio: 1 });
}

/** Turns the mouse wheel over one row, as a user does to move through the queue. */
export async function scrollQueueFrom(page: Page, text: string, deltaY: number): Promise<void> {
  await queuedRow(page, text).hover();
  await page.mouse.wheel(0, deltaY);
}

/** The message is in no row, with the queue open or gone altogether. */
export async function expectNotQueued(page: Page, text: string): Promise<void> {
  if (await queuePill(page).isVisible()) await openQueue(page);
  await expect(queuedRow(page, text)).toHaveCount(0);
  await closeQueue(page);
}

/** The queued prompt reached the transcript exactly once and left the queue. */
export async function expectDeliveredOnce(page: Page, text: string): Promise<void> {
  await expect(page.getByTestId("user-message").filter({ hasText: text })).toHaveCount(1, {
    timeout: 30_000,
  });
  await expectNotQueued(page, text);
}

export async function expectDeliveredImage(page: Page, text: string): Promise<void> {
  await expect(
    page
      .getByTestId("user-message")
      .filter({ hasText: text })
      .getByRole("button", { name: "Open image attachment" }),
  ).toHaveCount(1);
}

/** A page opened after the first one was closed, with the same stored app data. */
export async function reopenAgent(page: Page, agent: AgentWithOpenTurn): Promise<Page> {
  const reopened = await page.context().newPage();
  await hideDeveloperToasts(reopened);
  await openAgentRoute(reopened, agent);
  return reopened;
}

/** A second client of the same host: its own browser context and its own client id. */
export async function openSecondClient(
  browser: Browser,
  page: Page,
  agent: AgentWithOpenTurn,
): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ storageState: await page.context().storageState() });
  const second = await context.newPage();
  await second.addInitScript(() => localStorage.removeItem("@paseo:client-id-v1"));
  await hideDeveloperToasts(second);
  await openAgentRoute(second, agent);
  return { page: second, close: () => context.close() };
}
