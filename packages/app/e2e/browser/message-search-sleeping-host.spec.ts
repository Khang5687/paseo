import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { addConnectedHostAndReload, waitForConnectedHost } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

// A Mac-like host keeps a copy of its search index on the always-on host it sends file copies
// to. With the Mac asleep, Cmd+K still finds its chat there, marked, and says it opens on wake.
test.use({ hasTouch: true });

interface CopiesClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  addHost(input: { connection: string }): Promise<unknown>;
  listHosts(): Promise<{ hosts: { status: string }[] }>;
  updateFileCopySettings(input: { targetServerId?: string | null }): Promise<unknown>;
  searchAgentMessages(input: {
    query: string;
    sourceServerId?: string;
  }): Promise<{ results: { agentId: string }[] }>;
}

/** The chats the Omen finds in its copy of `sourceServerId`. */
async function copiedChats(omen: CopiesClient, sourceServerId: string): Promise<string[]> {
  const page = await omen.searchAgentMessages({ query: "libredesk", sourceServerId });
  return page.results.map((result) => result.agentId);
}

async function openSearch(page: Page) {
  // The sidebar stays open after the search closes; open it only when it is not.
  const search = page.locator('[data-testid="sidebar-search"]:visible').first();
  if (!(await search.isVisible())) {
    await page.getByRole("button", { name: "Open menu", exact: true }).first().tap();
  }
  await search.tap();
  const panel = page.getByTestId("command-center-panel");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await panel.getByTestId("command-center-input").fill("libredesk");
  return panel;
}

test.describe("Chat search with a sleeping host", () => {
  test.describe.configure({ timeout: 300_000 });

  test("finds the sleeping host's chat in its copy, marked, and once while it is awake", async ({
    page,
  }) => {
    const mac = await startIsolatedHostDaemon(
      `srv_mac_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    );
    const omen = await connectDaemonClient<CopiesClient>({ clientIdPrefix: "search-omen" });
    const macClient = await connectDaemonClient<CopiesClient>({
      clientIdPrefix: "search-mac",
      port: mac.port,
    });
    const workspace = await seedWorkspace({ repoPrefix: "search-sleeping-host-", port: mac.port });
    try {
      await macClient.addHost({ connection: `127.0.0.1:${getE2EDaemonPort()}` });
      await expect
        .poll(async () => (await macClient.listHosts()).hosts[0]?.status, { timeout: 30_000 })
        .toBe("online");
      await macClient.updateFileCopySettings({ targetServerId: getServerId() });
      const agent = await workspace.client.createAgent({
        provider: "mock",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: "Mac ticket chat",
        modeId: "load-test",
        model: "e2e-fast-stream",
        initialPrompt: "Open the libredesk ticket on the Mac",
        featureValues: { mockAssistantResponse: "Opened it." },
      });
      await expect
        .poll(() => copiedChats(omen, mac.serverId), { timeout: 60_000 })
        .toEqual([agent.id]);

      await page.goto("/");
      await addConnectedHostAndReload(page, {
        serverId: mac.serverId,
        label: "Mac box",
        port: mac.port,
        primaryLabel: "Omen box",
      });
      await waitForConnectedHost(page, {
        serverId: mac.serverId,
        endpoint: `localhost:${mac.port}`,
      });
      // The phone from here on: the sidebar sits behind the menu button.
      await page.setViewportSize({ width: 390, height: 844 });
      // Until the layout follows, the wide sidebar still shows its search, which then goes away.
      await expect(page.locator('[data-testid="sidebar-search"]:visible')).toHaveCount(0);
      const rows = page
        .getByTestId("command-center-results")
        .getByTestId(new RegExp(`^command-center-message-.*:${agent.id}$`));

      // Awake: the Mac answers itself, so its chat shows once and unmarked.
      let panel = await openSearch(page);
      await expect(rows).toHaveCount(1, { timeout: 30_000 });
      await expect(rows.getByText("Mac box asleep")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(panel).not.toBeVisible();

      // Asleep: the chat comes from the Omen's copy, marked, and tapping it does not navigate.
      await macClient.close();
      await mac.close();
      const url = page.url();
      panel = await openSearch(page);
      await expect(rows).toHaveCount(1, { timeout: 30_000 });
      await expect(rows.getByText("Mac box asleep", { exact: true })).toBeVisible();
      await expect(panel.getByText("Mac box asleep: searched its copy on Omen box")).toBeVisible();
      await expect(panel.getByText(/Mac box not reached/)).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("sleeping-host-search.png") });
      await rows.first().tap();
      await expect(page.getByText("This chat opens when Mac box wakes")).toBeVisible();
      // Let the toast finish fading in before the picture.
      await page.waitForTimeout(500);
      await page.screenshot({ path: test.info().outputPath("sleeping-host-tap.png") });
      expect(page.url()).toBe(url);
    } finally {
      await omen.close();
      await macClient.close().catch(() => undefined);
      await workspace.cleanup();
      await mac.close();
    }
  });
});
