import type { Page } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getE2EDaemonPort, getE2EMcpRequestInit } from "../support/helpers/daemon-port";
import { getActiveTabTestId } from "../support/helpers/launcher";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// A hidden chat's message to a visible chat goes to that chat's agent as the owner's ask. The app
// shows a normal message with one line under it that opens the hidden chat (docs/hidden-chats.md).

interface OwnerClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  deleteAgent(agentId: string): Promise<void>;
  setAgentHiddenFromAgents(agentId: string, hidden: boolean): Promise<void>;
}

const FROM_COACH = "Finish the export page today, then tell me what is left.";
const FROM_GONE = "Use the short names from the glossary.";

/** Sends through the chat's own agent tools: the daemon takes a hidden chat's messages only there. */
async function sendAs(hiddenId: string, agentId: string, prompt: string) {
  const mcp = new Client({ name: "hidden-chats-e2e", version: "1" });
  await mcp.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${getE2EDaemonPort()}/_internal/mcp/agents?callerAgentId=${hiddenId}`,
      ),
      { requestInit: getE2EMcpRequestInit() },
    ),
  );
  try {
    const sent = await mcp.callTool({ name: "send_agent_prompt", arguments: { agentId, prompt } });
    expect(sent, `send "${prompt}"`).not.toMatchObject({ isError: true });
  } finally {
    await mcp.close();
  }
}

async function seedRelayedMessages() {
  const builder = await seedMockAgentWorkspace({
    repoPrefix: "hidden-chat-relay-",
    title: "Export page",
  });
  const owner = await connectDaemonClient<OwnerClient>({
    clientIdPrefix: "hidden-chats-owner",
    clientType: "browser",
  });
  const relay = async (title: string, text: string) => {
    const hidden = await builder.client.createAgent({
      provider: "mock",
      cwd: builder.cwd,
      workspaceId: builder.workspaceId,
      title,
      model: "e2e-fast-stream",
    });
    await owner.setAgentHiddenFromAgents(hidden.id, true);
    await sendAs(hidden.id, builder.agentId, text);
    await expect
      .poll(async () => JSON.stringify(await builder.client.fetchAgentTimeline(builder.agentId)), {
        timeout: 30_000,
      })
      .toContain(text);
    await builder.client.waitForFinish(builder.agentId, 30_000);
    return hidden.id;
  };
  try {
    const goneId = await relay("Old coach", FROM_GONE);
    const coachId = await relay("Weekly coach", FROM_COACH);
    await owner.deleteAgent(goneId);
    return { builder, coachId };
  } finally {
    await owner.close();
  }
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
