import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getActiveTabTestId } from "../support/helpers/launcher";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// A hidden chat's message to a visible chat goes to that chat's agent as the owner's ask. The app
// shows a normal message with one line under it that opens the hidden chat (docs/hidden-chats.md).

interface OwnerClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  deleteAgent(agentId: string): Promise<void>;
}

const FROM_COACH = "Finish the export page today, then tell me what is left.";
const FROM_GONE = "Use the short names from the glossary.";

async function seedRelayedMessages() {
  const builder = await seedMockAgentWorkspace({
    repoPrefix: "hidden-chat-relay-",
    title: "Export page",
  });
  const relay = async (title: string, text: string) => {
    const hidden = await builder.client.createAgent({
      provider: "mock",
      cwd: builder.cwd,
      workspaceId: builder.workspaceId,
      title,
      model: "e2e-fast-stream",
      hiddenFromAgents: true,
    });
    await builder.client.sendAgentMessage(builder.agentId, text, { sourceAgentId: hidden.id });
    await builder.client.waitForFinish(builder.agentId, 30_000);
    return hidden.id;
  };
  const goneId = await relay("Old coach", FROM_GONE);
  const coachId = await relay("Weekly coach", FROM_COACH);
  const owner = await connectDaemonClient<OwnerClient>({
    clientIdPrefix: "hidden-chats-owner",
    clientType: "browser",
  });
  try {
    await owner.deleteAgent(goneId);
  } finally {
    await owner.close();
  }
  return { builder, coachId };
}

const message = (page: Page, text: string) =>
  page.getByTestId("user-message").filter({ hasText: text });

async function expectRelayLines(page: Page) {
  const line = message(page, FROM_COACH).getByTestId("user-message-relay");
  await expect(line).toHaveText("Sent by your hidden chat Weekly coach", { timeout: 30_000 });
  // The line replaces the sender label an ordinary agent message has above it.
  await expect(message(page, FROM_COACH).getByText(/passed on by a helper/)).toHaveCount(0);
  const bubble = await message(page, FROM_COACH)
    .getByText(FROM_COACH, { exact: true })
    .boundingBox();
  const box = await line.boundingBox();
  expect(box!.y).toBeGreaterThan(bubble!.y + bubble!.height);

  const gone = message(page, FROM_GONE).getByTestId("user-message-relay");
  await expect(gone).toHaveText("Sent by a hidden chat");
  await expect(gone).toBeDisabled();
  return line;
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("a message from a hidden chat says so under the bubble and a tap opens that chat", async ({
    page,
  }) => {
    const { builder } = await seedRelayedMessages();
    try {
      await openAgentRoute(page, builder);
      const line = await expectRelayLines(page);
      await page.screenshot({ path: test.info().outputPath("owner-relay-phone.png") });
      await line.tap();
      await expect(page.getByTestId("workspace-header-hidden-from-agents")).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await builder.cleanup();
    }
  });
});

test("the line under a hidden chat's message opens that chat on a wide screen", async ({
  page,
}) => {
  const { builder, coachId } = await seedRelayedMessages();
  try {
    await openAgentRoute(page, builder);
    const line = await expectRelayLines(page);
    await line.click();
    await expect.poll(() => getActiveTabTestId(page)).toContain(coachId);
  } finally {
    await builder.cleanup();
  }
});
