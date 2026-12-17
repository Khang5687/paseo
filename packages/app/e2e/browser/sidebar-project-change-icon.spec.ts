import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openProjectDirectoryWithHosts } from "../support/helpers/project-grouping";
import { projectEquivalenceViewKey } from "../support/helpers/project-view-key";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectSeedClient, type SeedDaemonClient } from "../support/helpers/seed-client";
import { createTempGitRepo } from "../support/helpers/workspace";

const PROJECT_NAME = "Change icon project";
const OTHER_PROJECT_NAME = "Other project";
const SHARED_REMOTE_URL = "https://github.com/e2e-paseo/project-change-icon.git";
const ICON_URL = "https://icons.e2e.test/icon.png";
// A 1×1 PNG: the daemon accepts any square image up to 1024×1024.
const ICON_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function createProject(
  client: SeedDaemonClient,
  projectPath: string,
  name: string,
  title: string,
) {
  const created = await client.createWorkspace({
    source: { kind: "directory", path: projectPath },
    title,
  });
  if (!created.workspace) throw new Error(created.error ?? `Failed to open ${projectPath}`);
  await client.renameProject(created.workspace.projectId, name);
  const listed = await client.listProjects();
  const project = listed.projects.find(
    (candidate) => candidate.projectId === created.workspace?.projectId,
  );
  if (!project?.projectKey) throw new Error(`Project ${project?.projectId} has no project key`);
  return { projectId: project.projectId, projectKey: project.projectKey };
}

async function customIconRevision(client: SeedDaemonClient, projectId: string) {
  const listed = await client.listProjects();
  return (
    listed.projects.find((project) => project.projectId === projectId)?.projectCustomIconRevision ??
    null
  );
}

/** Waits for a menu row to finish its open animation, so a screenshot shows the whole menu. */
async function expectSettled(locator: Locator) {
  await expect(locator).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      locator.evaluate((element) => {
        let opacity = 1;
        for (let node: Element | null = element; node; node = node.parentElement) {
          opacity *= Number(getComputedStyle(node).opacity);
        }
        return opacity;
      }),
    )
    .toBe(1);
  await expect
    .poll(async () => {
      const before = await locator.boundingBox();
      await locator.page().evaluate(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        requestAnimationFrame(() => resolve());
        return promise;
      });
      const after = await locator.boundingBox();
      return before?.y === after?.y && before?.x === after?.x;
    })
    .toBe(true);
}

/** The project header test IDs in the order the sidebar list shows them. */
async function projectHeaderOrder(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid^="sidebar-project-row-"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid") ?? ""));
}

function projectRowIcon(page: Page, projectViewKey: string) {
  return page
    .getByTestId(`sidebar-project-row-${projectViewKey}`)
    .locator('[data-testid="project-icon-only"], [data-testid^="project-status-indicator-"]')
    .filter({ visible: true })
    .first();
}

test("Change icon in a project menu sets the icon on every host of the project", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const secondary = await startIsolatedHostDaemon("sidebar-project-change-icon");
  const primaryRepo = await createTempGitRepo("change-icon-primary-", {
    originUrl: SHARED_REMOTE_URL,
  });
  const secondaryRepo = await createTempGitRepo("change-icon-secondary-", {
    originUrl: SHARED_REMOTE_URL,
  });
  // The phone's chip row shows only with two or more projects.
  const otherRepo = await createTempGitRepo("change-icon-other-");
  const primaryClient = await connectSeedClient();
  const secondaryClient = await connectSeedClient({ port: secondary.port });
  const created: Array<{ client: SeedDaemonClient; projectId: string }> = [];

  try {
    const primary = await createProject(primaryClient, primaryRepo.path, PROJECT_NAME, "Primary");
    created.push({ client: primaryClient, projectId: primary.projectId });
    const second = await createProject(
      secondaryClient,
      secondaryRepo.path,
      PROJECT_NAME,
      "Secondary",
    );
    created.push({ client: secondaryClient, projectId: second.projectId });
    const other = await createProject(primaryClient, otherRepo.path, OTHER_PROJECT_NAME, "Other");
    created.push({ client: primaryClient, projectId: other.projectId });
    expect(second.projectKey).toBe(primary.projectKey);
    const viewKey = projectEquivalenceViewKey(primary.projectKey);

    await page.route(ICON_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
        body: ICON_PNG,
      }),
    );
    await openProjectDirectoryWithHosts(page, {
      hosts: [{ serverId: secondary.serverId, label: "Secondary", port: secondary.port }],
      primaryLabel: "Primary",
    });

    // Desktop: right-click the project header.
    await page.getByTestId(`sidebar-project-row-${viewKey}`).click({ button: "right" });
    const headerRow = page.getByTestId(`sidebar-project-menu-change-icon-${viewKey}`);
    await expectSettled(headerRow);
    await page.screenshot({ path: test.info().outputPath("project-change-icon-header-menu.png") });
    await headerRow.click();
    const sheet = page.getByTestId("project-edit-sheet");
    await expect(sheet).toBeVisible();
    await page.getByTestId("project-edit-image-url").fill(ICON_URL);
    await page.getByTestId("project-edit-save").click();
    await expect(sheet).toBeHidden({ timeout: 30_000 });

    await expect.poll(() => customIconRevision(primaryClient, primary.projectId)).not.toBeNull();
    await expect.poll(() => customIconRevision(secondaryClient, second.projectId)).not.toBeNull();
    await expect(projectRowIcon(page, viewKey).locator('img[src^="data:image/png"]')).toHaveCount(
      1,
      { timeout: 30_000 },
    );

    // Phone width: the chip's menu (a hold on a phone, right-click here) has the same row.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open menu", exact: true }).first().click();
    const chip = page.getByTestId(`sidebar-project-chip-item-${viewKey}`);
    await expect(chip).toBeVisible();
    await chip.click({ button: "right" });
    const changeIconRow = page.getByTestId(`sidebar-project-chip-change-icon-${viewKey}`);
    await expectSettled(changeIconRow);
    await page.screenshot({ path: test.info().outputPath("project-change-icon-chip-menu.png") });
    await changeIconRow.click();
    await expect(sheet).toBeVisible();
    await page.getByTestId("project-edit-use-automatic").click();
    await expectSettled(page.getByTestId("project-edit-save"));
    await page.screenshot({ path: test.info().outputPath("project-change-icon-compact.png") });
    await page.getByTestId("project-edit-save").click();
    await expect(sheet).toBeHidden({ timeout: 30_000 });

    await expect.poll(() => customIconRevision(primaryClient, primary.projectId)).toBeNull();
    await expect.poll(() => customIconRevision(secondaryClient, second.projectId)).toBeNull();
  } finally {
    for (const project of created) {
      await project.client.removeProject(project.projectId).catch(() => undefined);
    }
    await primaryClient.close().catch(() => undefined);
    await secondaryClient.close().catch(() => undefined);
    await primaryRepo.cleanup().catch(() => undefined);
    await secondaryRepo.cleanup().catch(() => undefined);
    await otherRepo.cleanup().catch(() => undefined);
    await secondary.close().catch(() => undefined);
  }
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("holding a project header opens its menu and does not drag it", async ({ page }) => {
    test.setTimeout(180_000);
    const firstRepo = await createTempGitRepo("change-icon-touch-first-");
    const secondRepo = await createTempGitRepo("change-icon-touch-second-");
    const client = await connectSeedClient();
    const created: string[] = [];

    try {
      const first = await createProject(client, firstRepo.path, PROJECT_NAME, "First");
      created.push(first.projectId);
      const second = await createProject(client, secondRepo.path, OTHER_PROJECT_NAME, "Second");
      created.push(second.projectId);
      const projectRows = new Set(
        [first, second].map(
          (project) => `sidebar-project-row-${projectEquivalenceViewKey(project.projectKey)}`,
        ),
      );

      // The phone layout starts on a chat screen; its menu button opens the sidebar.
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).first().tap();
      const shownOrder = async () =>
        (await projectHeaderOrder(page)).filter((testID) => projectRows.has(testID));
      await expect.poll(shownOrder, { timeout: 60_000 }).toHaveLength(2);
      const orderBefore = await shownOrder();
      const topHeader = page.getByTestId(orderBefore[0]);
      const bottomHeader = page.getByTestId(orderBefore[1]);
      await expect(bottomHeader).toBeInViewport();
      const topBox = await topHeader.boundingBox();
      const bottomBox = await bottomHeader.boundingBox();
      if (!topBox || !bottomBox) throw new Error("project headers must be laid out");
      const start = { x: topBox.x + topBox.width / 2, y: topBox.y + topBox.height / 2 };
      const cdp = await page.context().newCDPSession(page);

      // Hold and move: a phone row would lift after 180 ms. The header must stay put.
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
      await page.waitForTimeout(400);
      const endY = bottomBox.y + bottomBox.height + 24;
      for (let step = 1; step <= 10; step += 1) {
        const y = start.y + ((endY - start.y) * step) / 10;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: start.x, y }],
        });
        await page.waitForTimeout(30);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(500);
      expect(await shownOrder()).toEqual(orderBefore);

      // Hold still: mobile Chrome turns the hold into a `contextmenu` event at the finger.
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
      await page.waitForTimeout(600);
      await topHeader.evaluate((element, point) => {
        element.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX: point.x,
            clientY: point.y,
            button: 2,
          }),
        );
      }, start);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await cdp.detach();

      const viewKey = orderBefore[0].slice("sidebar-project-row-".length);
      const changeIconRow = page.getByTestId(`sidebar-project-menu-change-icon-${viewKey}`);
      await expectSettled(changeIconRow);
      await expect(page.getByTestId(`sidebar-project-menu-move-bottom-${viewKey}`)).toBeVisible();
      await expect(page.getByTestId(`sidebar-project-menu-reorder-${viewKey}`)).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("project-change-icon-header-hold.png"),
      });
      await changeIconRow.tap();
      await expect(page.getByTestId("project-edit-sheet")).toBeVisible();
    } finally {
      for (const projectId of created) {
        await client.removeProject(projectId).catch(() => undefined);
      }
      await client.close().catch(() => undefined);
      await firstRepo.cleanup().catch(() => undefined);
      await secondRepo.cleanup().catch(() => undefined);
    }
  });
});
