import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { waitForSettledPosition } from "../support/helpers/sheet-layout";

// Tapping a row of a chat's Background list opens that job's details: on a wide screen beside the
// list, on a phone as a page of the sheet. The row used to do nothing on a wide screen, because
// the page had no anchor to open beside.

async function seedJobChat(): Promise<{ workspace: SeededWorkspace; agentId: string }> {
  const workspace = await seedWorkspace({ repoPrefix: "background-details-" });
  try {
    const created = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Background job chat",
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Start a synthetic background job.",
    });
    await workspace.client.waitForFinish(created.id, 30_000);
    return { workspace, agentId: created.id };
  } catch (error) {
    await workspace.cleanup();
    throw error;
  }
}

async function shot(page: Page, name: string): Promise<void> {
  const path = test.info().outputPath(name);
  await page.screenshot({ path, animations: "disabled" });
  await test.info().attach(name, { path, contentType: "image/png" });
}

async function openRowDetails(page: Page, compact: boolean): Promise<Locator> {
  await page.getByTestId("background-work").click();
  const panel = page.getByTestId(
    compact ? "background-work-panel-content" : "background-work-panel",
  );
  if (compact) await waitForSettledPosition(panel);
  const row = page.locator('[data-testid^="background-work-row-"]').first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  const details = page.getByTestId("background-work-details");
  await expect(details).toBeVisible();
  return details;
}

test.describe("background work details", () => {
  test.describe("desktop", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("a row opens the job's details beside the list", async ({ page }) => {
      const { workspace, agentId } = await seedJobChat();
      try {
        await gotoAppShell(page);
        await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
        const details = await openRowDetails(page, false);
        await expect(details).toContainText("Synthetic background job");
        await expect(details).toContainText("sleep 600");
        await shot(page, "desktop-background-details.png");
      } finally {
        await workspace.cleanup();
      }
    });
  });

  test.describe("phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("tapping a row opens the job's details", async ({ page }) => {
      const { workspace, agentId } = await seedJobChat();
      try {
        await gotoAppShell(page);
        await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
        const details = await openRowDetails(page, true);
        await expect(details).toContainText("sleep 600");
        await waitForSettledPosition(details);
        await shot(page, "phone-background-details.png");
      } finally {
        await workspace.cleanup();
      }
    });
  });
});
