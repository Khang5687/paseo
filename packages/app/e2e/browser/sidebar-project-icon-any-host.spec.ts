import { expect, test, type Page } from "../support/fixtures";
import { openProjectDirectoryWithHosts } from "../support/helpers/project-grouping";
import { projectEquivalenceViewKey } from "../support/helpers/project-view-key";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectSeedClient, type SeedDaemonClient } from "../support/helpers/seed-client";
import { createTempGitRepo } from "../support/helpers/workspace";

const PROJECT_NAME = "Icon project";
const SHARED_REMOTE_URL = "https://github.com/e2e-paseo/project-icon-any-host.git";
const ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#c00"/></svg>';

async function createProject(client: SeedDaemonClient, projectPath: string, title: string) {
  const created = await client.createWorkspace({
    source: { kind: "directory", path: projectPath },
    title,
  });
  if (!created.workspace) throw new Error(created.error ?? `Failed to open ${projectPath}`);
  await client.renameProject(created.workspace.projectId, PROJECT_NAME);
  const listed = await client.listProjects();
  const project = listed.projects.find(
    (candidate) => candidate.projectId === created.workspace?.projectId,
  );
  if (!project?.projectKey) throw new Error(`Project ${project?.projectId} has no project key`);
  return { projectId: project.projectId, projectKey: project.projectKey };
}

function projectRowIcon(page: Page, projectViewKey: string) {
  return page
    .getByTestId(`sidebar-project-row-${projectViewKey}`)
    .locator('[data-testid="project-icon-only"], [data-testid^="project-status-indicator-"]')
    .filter({ visible: true })
    .first();
}

async function expectProjectIconImage(page: Page, projectViewKey: string) {
  const icon = projectRowIcon(page, projectViewKey);
  // Web draws the icon as an image of the icon's data URI; the fallback is a letter tile.
  await expect(icon.locator('img[src^="data:image/svg+xml"]')).toHaveCount(1, {
    timeout: 30_000,
  });
  await expect(icon).not.toContainText("I");
}

test("the sidebar shows a project's icon when only a later host has it", async ({ page }) => {
  test.setTimeout(180_000);
  const secondary = await startIsolatedHostDaemon("sidebar-project-icon-any-host");
  // The primary host comes first in the project's hosts and has no icon file.
  const primaryRepo = await createTempGitRepo("icon-any-host-primary-", {
    originUrl: SHARED_REMOTE_URL,
  });
  const secondaryRepo = await createTempGitRepo("icon-any-host-secondary-", {
    originUrl: SHARED_REMOTE_URL,
    files: [{ path: "icon.svg", content: ICON_SVG }],
  });
  const primaryClient = await connectSeedClient();
  const secondaryClient = await connectSeedClient({ port: secondary.port });
  const created: Array<{ client: SeedDaemonClient; projectId: string }> = [];

  try {
    const primaryProject = await createProject(primaryClient, primaryRepo.path, "Primary chat");
    created.push({ client: primaryClient, projectId: primaryProject.projectId });
    const secondaryProject = await createProject(
      secondaryClient,
      secondaryRepo.path,
      "Secondary chat",
    );
    created.push({ client: secondaryClient, projectId: secondaryProject.projectId });
    expect(secondaryProject.projectKey).toBe(primaryProject.projectKey);
    const viewKey = projectEquivalenceViewKey(primaryProject.projectKey);

    await openProjectDirectoryWithHosts(page, {
      hosts: [{ serverId: secondary.serverId, label: "Secondary", port: secondary.port }],
      primaryLabel: "Primary",
    });
    await expectProjectIconImage(page, viewKey);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open menu", exact: true }).first().click();
    await expectProjectIconImage(page, viewKey);
    // The drawer slides in; capture it once the icon is fully on screen.
    await expect(projectRowIcon(page, viewKey)).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath("project-icon-any-host-compact.png") });
  } finally {
    for (const project of created) {
      await project.client.removeProject(project.projectId).catch(() => undefined);
    }
    await primaryClient.close().catch(() => undefined);
    await secondaryClient.close().catch(() => undefined);
    await primaryRepo.cleanup().catch(() => undefined);
    await secondaryRepo.cleanup().catch(() => undefined);
    await secondary.close().catch(() => undefined);
  }
});
