import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { expect, test, type Page } from "../support/fixtures";
import { composerLocator, expectComposerText, submitMessage } from "../support/helpers/composer";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";
import { tapSheetBackdrop } from "../support/helpers/sheet";

const QUESTIONS = [
  "Two things before I build.",
  "",
  "❓ **Q818** - **Strip icons**: round or square?",
  "",
  "➡️ round, like the avatars",
  "",
  "---",
  "",
  "❓ **Q819** - **Sidebar order**: newest first or oldest first?",
  "",
  "➡️ newest first",
].join("\n");

const seed = (title: string, reply: string) =>
  seedMockAgentWorkspace({
    repoPrefix: "messages-offline-",
    title,
    initialPrompt: "Hello.",
    featureValues: { mockAssistantResponses: [reply, "Got it.", "Got it.", "Got it."] },
  });

/** What the agent got from him, in order. */
async function wordsOnTheHost(agentId: string): Promise<string[]> {
  const client = await connectDaemonClient<
    Pick<DaemonClient, "connect" | "close" | "fetchAgentTimeline">
  >({ clientIdPrefix: "messages-offline" });
  try {
    const { entries } = await client.fetchAgentTimeline(agentId, { limit: 200 });
    return entries.flatMap(({ item }) => (item.type === "user_message" ? [item.text] : []));
  } finally {
    await client.close();
  }
}

const row = (page: Page, text: string) =>
  page.getByTestId("user-message").filter({ hasText: text });

test("messages sent with no host wait in the chat and go out in order", async ({ page }) => {
  test.setTimeout(240_000);
  const gate = await installDaemonWebSocketGate(page);
  const session = await seed("Messages offline", "Hi.");
  try {
    await openAgentRoute(page, session);
    await expect(page.getByText("Hi.", { exact: true })).toBeVisible({ timeout: 120_000 });
    await gate.drop();
    await gate.waitForBlockedConnection();

    for (const text of ["first words", "second words", "third words"]) {
      await submitMessage(page, text);
      await expect(row(page, text).getByTestId("message-wait")).toContainText("Goes out when");
      await expectComposerText(composerLocator(page), "");
    }

    await row(page, "second words").getByTestId("message-wait-cancel").click();
    await expect(row(page, "second words")).toHaveCount(0);
    await expectComposerText(composerLocator(page), "second words");

    gate.restore();
    await expect(page.getByTestId("message-wait")).toHaveCount(0, { timeout: 60_000 });
    await expect
      .poll(() => wordsOnTheHost(session.agentId), { timeout: 30_000 })
      .toEqual(["Hello.", "first words", "third words"]);
    await expect(row(page, "first words")).toHaveCount(1);
    await expect(row(page, "third words")).toHaveCount(1);
    await expectComposerText(composerLocator(page), "second words");
  } finally {
    await session.cleanup();
  }
});

test("a message left waiting goes out after the app was closed", async ({ page }) => {
  test.setTimeout(240_000);
  const gate = await installDaemonWebSocketGate(page);
  const session = await seed("Message left waiting", "Hi.");
  try {
    await openAgentRoute(page, session);
    await expect(page.getByText("Hi.", { exact: true })).toBeVisible({ timeout: 120_000 });
    await gate.drop();
    await gate.waitForBlockedConnection();
    await submitMessage(page, "still here");
    await expect(row(page, "still here").getByTestId("message-wait")).toBeVisible();

    // The app starts again with the host still away.
    await page.reload();
    await expect(row(page, "still here").getByTestId("message-wait")).toBeVisible({
      timeout: 60_000,
    });
    await submitMessage(page, "and this");
    await expect(row(page, "and this").getByTestId("message-wait")).toBeVisible();

    gate.restore();
    await expect
      .poll(() => wordsOnTheHost(session.agentId), { timeout: 120_000 })
      .toEqual(["Hello.", "still here", "and this"]);
    await expect(row(page, "still here")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId("message-wait")).toHaveCount(0);
  } finally {
    await session.cleanup();
  }
});

test("a chat that never loaded waits for its host again when its only message is taken back", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const gate = await installDaemonWebSocketGate(page);
  const opened = await seed("Opened before", "Hi.");
  const never = await seed("Never opened", "Unread words.");
  try {
    await openAgentRoute(page, opened);
    await expect(page.getByText("Hi.", { exact: true })).toBeVisible({ timeout: 120_000 });
    const neverRow = page.getByTestId(
      `sidebar-workspace-row-${getServerId()}:${never.workspaceId}`,
    );
    await expect(neverRow).toBeVisible();
    await gate.drop();
    await gate.waitForBlockedConnection();
    await neverRow.click();
    await expect(page.getByTestId("agent-history-offline")).toBeVisible();

    await submitMessage(page, "too early");
    await row(page, "too early").getByTestId("message-wait-cancel").click();
    await expect(row(page, "too early")).toHaveCount(0);
    await expect(page.getByTestId("agent-history-offline")).toBeVisible();
    await expect(page.getByText("Start chatting with this agent...")).toHaveCount(0);

    gate.restore();
    await expect(page.getByText("Unread words.", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expectComposerText(composerLocator(page), "too early");
  } finally {
    await opened.cleanup();
    await never.cleanup();
  }
});

test("answers sent with no host leave their cards and go out", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const gate = await installDaemonWebSocketGate(page);
  const session = await seed("Answers offline", QUESTIONS);
  try {
    await openAgentRoute(page, session);
    const pill = page.getByTestId("open-questions-pill");
    await expect(pill).toContainText("2 open questions", { timeout: 120_000 });
    await gate.drop();
    await gate.waitForBlockedConnection();

    const send = page.getByTestId("open-questions-send");
    await pill.click();
    await page.getByTestId("open-question-Q818-pick").click();
    await send.click();
    const answer = page.getByTestId("user-message").filter({ hasText: "Q818" });
    await expect(answer.getByTestId("message-wait")).toContainText("Goes out when");
    await expect(page.getByTestId("open-question-Q818")).toHaveCount(0);

    // The sheet stays for the other question, and it covers the row.
    await tapSheetBackdrop(page);
    await expect(send).toHaveCount(0);
    await answer.getByTestId("message-wait-cancel").click();
    await expect(answer).toHaveCount(0);
    await expect(pill).toContainText("2 open questions");
    await expectComposerText(composerLocator(page), "");

    if (!(await send.isVisible())) await pill.click();
    await send.click();
    await expect(answer.getByTestId("message-wait")).toBeVisible();
    gate.restore();
    await expect
      .poll(
        async () =>
          (await wordsOnTheHost(session.agentId)).filter((text) => text.includes("Q818")).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    await expect(page.getByTestId("message-wait")).toHaveCount(0);
  } finally {
    await session.cleanup();
  }
});

test("a message sent into a link that went silent says it is still sending", async ({ page }) => {
  test.setTimeout(240_000);
  let isSilent = false;
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const host = browser.connectToServer();
    browser.onMessage((message) => {
      if (!isSilent) host.send(message);
    });
    host.onMessage((message) => {
      if (!isSilent) browser.send(message);
    });
  });
  const session = await seed("Silent link", "Hi.");
  try {
    await openAgentRoute(page, session);
    await expect(page.getByText("Hi.", { exact: true })).toBeVisible({ timeout: 120_000 });
    isSilent = true;

    await submitMessage(page, "from the tunnel");
    const message = row(page, "from the tunnel");
    await expect(message.getByTestId("message-sending")).toHaveText("Sending…", { timeout: 6000 });
    // Without the check the connection would count as alive for up to 45 s.
    await expect(message.getByTestId("message-wait")).toContainText("Goes out when", {
      timeout: 20_000,
    });

    isSilent = false;
    await expect
      .poll(() => wordsOnTheHost(session.agentId), { timeout: 60_000 })
      .toEqual(["Hello.", "from the tunnel"]);
    await expect(message.getByTestId("message-wait")).toHaveCount(0);
    await expect(message.getByTestId("message-sending")).toHaveCount(0);
    await expect(message).toHaveCount(1);
  } finally {
    await session.cleanup();
  }
});
