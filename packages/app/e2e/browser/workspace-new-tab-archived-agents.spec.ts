import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test } from "../support/fixtures";
import { openNewTabMenuWithShortcut } from "../support/helpers/launcher";
import { getServerId } from "../support/helpers/server-id";
import { connectSeedClient, type SeedDaemonClient } from "../support/helpers/seed-client";
import { createTempGitRepo } from "../support/helpers/workspace";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import {
  archiveAgentFromDaemon,
  createMockIdleAgent,
  expectWorkspaceTabVisible,
  fetchAgentArchivedAt,
} from "../support/helpers/archive-tab";
import {
  expectArchivedAgentsList,
  expectNewTabArchivedAgents,
  expectNewTabWithoutArchivedAgents,
  openArchivedAgentFromNewTab,
  seedArchivedAgents,
  showAllArchivedAgentsFromNewTab,
} from "../support/helpers/archived-agents";

test.describe("New tab screen of a workspace whose agents are all archived", () => {
  let client: SeedDaemonClient;
  let repo: { path: string; cleanup: () => Promise<void> };
  let projectId: string;
  let workspaceId: string;

  test.describe.configure({ timeout: 300_000 });

  test.beforeEach(async () => {
    repo = await createTempGitRepo("new-tab-archived-");
    client = await connectSeedClient();
    const created = await client.createWorkspace({
      source: { kind: "directory", path: repo.path },
    });
    if (!created.workspace) {
      throw new Error(created.error ?? `Failed to create workspace ${repo.path}`);
    }
    projectId = created.workspace.projectId;
    workspaceId = created.workspace.id;
  });

  test.afterEach(async () => {
    await client?.removeProject(projectId).catch(() => undefined);
    await client?.close().catch(() => undefined);
    await repo?.cleanup();
  });

  test("lists the archived agents under the launchers on a phone", async ({ page }) => {
    const nonce = randomUUID().slice(0, 6);
    const archived = await seedArchivedAgents(client, {
      cwd: repo.path,
      workspaceId,
      titles: ["Heron", "Otter", "Lynx", "Ibis", "Vole", "Wren"].map((name) => `${name} ${nonce}`),
    });
    const latestFirst = archived.map((agent) => agent.title).toReversed();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));

    await test.step("the five latest sit under the launchers, then Show all", async () => {
      await expectNewTabArchivedAgents(page, latestFirst.slice(0, 5), { showAll: true });
    });

    await test.step("Show all lists every one in Command Center", async () => {
      const panel = await showAllArchivedAgentsFromNewTab(page);
      await expectArchivedAgentsList(panel, latestFirst);
      await page.keyboard.press("Escape");
      await expect(panel).not.toBeVisible();
    });

    await test.step("tapping one opens it read-only, still archived", async () => {
      const otter = archived[1];
      await openArchivedAgentFromNewTab(page, otter.id);
      await expect(page.getByText("This agent is archived").filter({ visible: true })).toBeVisible({
        timeout: 30_000,
      });
      expect(await fetchAgentArchivedAt(client, otter.id)).not.toBeNull();
    });
  });

  test("lists them only once no live agent is left", async ({ page }) => {
    const nonce = randomUUID().slice(0, 6);
    const [heron] = await seedArchivedAgents(client, {
      cwd: repo.path,
      workspaceId,
      titles: [`Heron ${nonce}`],
    });
    const pelican = await createMockIdleAgent(client, {
      cwd: repo.path,
      workspaceId,
      title: `Pelican ${nonce}`,
    });

    await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));
    await expectWorkspaceTabVisible(page, pelican.id);

    await test.step("a workspace with a live agent shows the launchers alone", async () => {
      await openNewTabMenuWithShortcut(page);
      await expectNewTabWithoutArchivedAgents(page);
    });

    await test.step("archiving its last live agent brings the list", async () => {
      await archiveAgentFromDaemon(client, pelican.id);
      await expectNewTabArchivedAgents(page, [pelican.title, heron.title], { showAll: false });
    });
  });
});
