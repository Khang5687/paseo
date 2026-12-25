import { rename } from "node:fs/promises";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { fetchAgentArchivedAt } from "../support/helpers/archive-tab";
import { openCommandCenter } from "../support/helpers/command-center";
import {
  installDaemonWebSocketGate,
  type DaemonWebSocketGate,
} from "../support/helpers/daemon-websocket-gate";
import { pressDirectNewTabShortcut } from "../support/helpers/launcher";
import {
  openAgentChat,
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";
import { openArchivedWorkspaceFromSidebar } from "../support/helpers/workspace-recovery";

const PADDING = Array.from({ length: 60 }, (_, index) => `padding${index}`).join(" ");
const REPLY = [
  "Read [the guide](./guide.md).",
  ...Array.from({ length: 6 }, (_, index) => `Paragraph ${index}. ${PADDING}`),
].join("\n\n");
const FIRST = "Open the libredesk ticket for the refund";
const LAST = "Prompt number 7";
/** What the app asks of a host when it changes, wakes or feeds a chat. */
const ACTING_REQUESTS = [
  "send_agent_message_request",
  "workspace.recovery.restore.request",
  "refresh_agent_request",
  "resume_agent_request",
  "cancel_agent_request",
  "archive_agent_request",
  "update_agent_request",
  "delete_agent_request",
  "archive_workspace_request",
];

test.describe("Reading an archived chat", () => {
  test.describe.configure({ timeout: 240_000 });

  test("opens like any chat, answers find and links, and changes nothing until Unarchive", async ({
    page,
  }) => {
    const gate = await installDaemonWebSocketGate(page);
    const { archived, live } = await seedChats();
    try {
      await openAgentChat(page, live);
      await openArchivedWorkspaceFromSidebar(page, archived.workspaceId);

      await test.step("the newest message, the archived line and no box", async () => {
        await expectReading(page, archived);
        await expectNewestReply(page);
        await expect(page.getByTestId("workspace-recovery-action")).toHaveText("Unarchive");
      });

      await test.step("keys find words and act on nothing", async () => {
        await page.keyboard.press("Enter");
        await page.keyboard.press("Escape");
        // The new-agent key: what it opened would be there once the workspace is back.
        await pressDirectNewTabShortcut(page, "a");
        await page.keyboard.press("ControlOrMeta+f");
        const find = page.getByRole("textbox", { name: "Find in this chat", exact: true });
        await find.fill("libredesk");
        await expect(message(page, FIRST)).toBeInViewport({ timeout: 30_000 });
        await page.keyboard.press("Escape");
        await expect(find).toHaveCount(0);
        await expectReading(page, archived);
      });

      await test.step("Your messages lists them and jumps", async () => {
        await page.getByTestId("workspace-header-menu-trigger").filter({ visible: true }).click();
        await page.getByTestId("workspace-header-own-messages").click();
        await page.getByRole("button", { name: /^Message 8, / }).click();
        await expect(message(page, LAST)).toBeInViewport({ timeout: 30_000 });
      });

      await test.step("a file link opens the file over the chat, and Back closes it", async () => {
        await openGuide(page);
        await expect(file(page).getByText("How the garden works")).toBeVisible();
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await expect(file(page)).toHaveCount(0);
        await expectReading(page, archived);
      });

      await test.step("a reload shows it again, and it is still archived", async () => {
        await page.reload();
        await expectReading(page, archived);
        await expectNothingChanged(gate, archived);
      });

      await test.step("Unarchive lands in the same chat, live", async () => {
        await page.getByTestId("workspace-recovery-action").click();
        await expect(page.getByRole("textbox", { name: "Message agent..." })).toBeEditable({
          timeout: 30_000,
        });
        await expect(page.getByTestId("archived-chat")).toHaveCount(0);
        await expect(message(page, LAST)).toBeAttached();
        await waitForWorkspaceTabsVisible(page);
        await expect(page.locator('[data-testid^="workspace-tab-draft"]')).toHaveCount(0);
      });
    } finally {
      await archived.cleanup();
      await live.cleanup();
    }
  });

  test("on a phone a search lands on the found message, and Back returns to that search", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const gate = await installDaemonWebSocketGate(page);
    const { archived, live } = await seedChats();
    try {
      await openAgentChat(page, live);
      await page.getByRole("button", { name: "Open menu", exact: true }).click();
      const panel = await openCommandCenter(page);
      await panel.getByTestId("command-center-input").fill("libredesk");
      const found = panel.getByTestId(
        new RegExp(`^command-center-message-.*:${archived.agentId}$`),
      );
      await expect(found).toBeVisible({ timeout: 30_000 });
      await found.click();
      await expectReading(page, archived);
      await expect(message(page, FIRST)).toBeInViewport({ timeout: 30_000 });

      await page.getByTestId("header-back-button").click();
      await expect(panel.getByTestId("command-center-input")).toHaveValue("libredesk");
      await expect(found).toBeVisible({ timeout: 30_000 });
      await found.click();
      await expectReading(page, archived);
      await expectNothingChanged(gate, archived);
    } finally {
      await archived.cleanup();
      await live.cleanup();
    }
  });

  test("a chat whose folder is gone still reads, and its links say the file is gone", async ({
    page,
  }) => {
    const { archived, live } = await seedChats();
    const gone = `${archived.cwd}-gone`;
    await rename(archived.cwd, gone);
    try {
      // A link names the chat, not the workspace's latest one.
      await openAgentRoute(page, archived);
      await expectReading(page, archived);
      await expect(page.getByTestId("workspace-archived-reason")).toHaveText(
        "Its folder is gone, so you can only read it.",
      );
      await expect(page.getByRole("button", { name: "Unarchive" })).toHaveCount(0);
      await openGuide(page);
      await expect(file(page).getByText("File not found", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
    } finally {
      await rename(gone, archived.cwd);
      await archived.cleanup();
      await live.cleanup();
    }
  });

  test("a history the host cannot read says so and offers another try", async ({ page }) => {
    const gate = await installDaemonWebSocketGate(page);
    const { archived, live } = await seedChats();
    try {
      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      const refusal = gate.routeClientRequests(
        (request) =>
          request.type === "fetch_agent_timeline_request" && request.agentId === archived.agentId
            ? "refuse"
            : null,
        "The session file is gone.",
      );
      await openArchivedWorkspaceFromSidebar(page, archived.workspaceId);
      await expect(page.getByTestId("agent-archived-callout")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText("The session file is gone.", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("workspace-recovery-action")).toHaveText("Unarchive");

      refusal.remove();
      await page.getByRole("button", { name: "Retry" }).click();
      await expectNewestReply(page);
    } finally {
      await archived.cleanup();
      await live.cleanup();
    }
  });
});

async function seedChats(): Promise<{ archived: MockAgentWorkspace; live: MockAgentWorkspace }> {
  const archived = await seedMockAgentWorkspace({
    repoPrefix: "read-archived-",
    title: "Garden plan",
    initialPrompt: FIRST,
    featureValues: { mockAssistantResponse: REPLY },
    repo: { files: [{ path: "guide.md", content: "How the garden works\n" }] },
  });
  const live = await seedMockAgentWorkspace({
    repoPrefix: "read-archived-live-",
    title: "Live chat",
    initialPrompt: "Say hello",
    featureValues: { mockAssistantResponse: "Hello there." },
  });
  await archived.client.waitForFinish(archived.agentId, 15_000);
  for (let index = 1; index < 8; index += 1) {
    await archived.client.sendAgentMessage(archived.agentId, `Prompt number ${index}`);
    await archived.client.waitForFinish(archived.agentId, 15_000);
  }
  await live.client.waitForFinish(live.agentId, 15_000);
  const { error } = await archived.client.archiveWorkspace(archived.workspaceId);
  expect(error).toBeNull();
  await expect
    .poll(() => fetchAgentArchivedAt(archived.client, archived.agentId), { timeout: 30_000 })
    .not.toBeNull();
  return { archived, live };
}

async function expectReading(page: Page, chat: MockAgentWorkspace): Promise<void> {
  await expect(page.getByTestId(`agent-chat-${chat.agentId}`)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("agent-archived-callout")).toContainText("This agent is archived");
  await expect(page.getByTestId("message-input-root").filter({ visible: true })).toHaveCount(0);
}

async function expectNothingChanged(
  gate: DaemonWebSocketGate,
  chat: MockAgentWorkspace,
): Promise<void> {
  const sent = ACTING_REQUESTS.flatMap((type) =>
    gate
      .getClientRequests(type)
      .filter((request) => request.agentId === chat.agentId || !request.agentId),
  );
  expect(sent).toEqual([]);
  expect(await fetchAgentArchivedAt(chat.client, chat.agentId)).not.toBeNull();
  const listed = await chat.client.listArchivedWorkspaces({ limit: 200 });
  expect(listed.workspaces.map(({ workspaceId }) => workspaceId)).toContain(chat.workspaceId);
}

/** The chat stands at its end. */
async function expectNewestReply(page: Page): Promise<void> {
  await expect(page.getByText(/^Paragraph 5\. /).last()).toBeInViewport({ timeout: 30_000 });
}

function message(page: Page, text: string) {
  return page.getByTestId("user-message").getByText(text, { exact: true });
}

function file(page: Page) {
  return page.getByTestId("archived-chat-file");
}

async function openGuide(page: Page): Promise<void> {
  await page
    .getByTestId("assistant-message")
    .getByRole("link", { name: "the guide", exact: true })
    .filter({ visible: true })
    .last()
    .click();
  await expect(file(page)).toBeVisible();
}
