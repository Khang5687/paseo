import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parentAddressLabels } from "@getpaseo/protocol/agent-labels";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { projectEquivalenceViewKey } from "../support/helpers/project-view-key";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openMobileAgentSidebar } from "../support/helpers/sidebar";

// The project page on a phone: tap the project's name in the sidebar, see its manager, the
// manager's Goal and Left to do, its subagent and the project's brief, then open the manager.

const MANAGER_REPLY = [
  "The page is wired.",
  "",
  "Goal: ship the project page.",
  "",
  "Left to do",
  "- build it with the next fork build (agent)",
  "- Q547 pick the chip hold (you)",
].join("\n");

/** A held touch, as a finger does it: touch start, wait, touch end. */
async function longPress(page: Page, target: Locator): Promise<void> {
  // The phone sidebar slides in: a hold that starts mid-slide moves under the finger and cancels.
  // A trial tap waits until the target is visible and has stopped moving, and taps nothing.
  await target.tap({ trial: true });
  const box = await target.boundingBox();
  if (!box) throw new Error("long-press target must be laid out");
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await page.waitForTimeout(900);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("tapping a project name opens its page with the manager, Now, subagents and files", async ({
  page,
}) => {
  test.setTimeout(120_000);
  let project: SeededWorkspace | null = null;
  try {
    project = await seedWorkspace({ repoPrefix: "project-page-", title: "project page work" });
    const briefs = path.join(project.repoPath, ".agents", "briefs");
    await mkdir(briefs, { recursive: true });
    await writeFile(path.join(briefs, "page-brief.md"), "# Page brief\n");

    const manager = await project.client.createAgent({
      provider: "mock",
      cwd: project.repoPath,
      workspaceId: project.workspaceId,
      title: "Page manager",
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Plan the page.",
      labels: { role: "main" },
      featureValues: { mockAssistantResponses: [MANAGER_REPLY] },
    });
    await project.client.waitForFinish(manager.id, 30_000);
    const subagent = await project.client.createAgent({
      provider: "mock",
      cwd: project.repoPath,
      workspaceId: project.workspaceId,
      title: "Page helper",
      modeId: "load-test",
      model: "thirty-minute-stream",
      initialPrompt: "keep streaming for the test",
      labels: {
        role: "helper",
        ...parentAddressLabels({ serverId: getServerId(), agentId: manager.id }),
      },
    });

    await gotoAppShell(page);
    await openMobileAgentSidebar(page);

    // The chevron after the name still folds the project in place; only the name opens the page.
    const chevron = page.locator(
      `[data-testid="sidebar-project-chevron-${projectEquivalenceViewKey(project.projectKey)}"]:visible`,
    );
    const workspaceRow = page.locator(
      `[data-testid="sidebar-workspace-row-${getServerId()}:${project.workspaceId}"]:visible`,
    );
    await expect(workspaceRow).toHaveCount(1, { timeout: 30_000 });
    await chevron.tap();
    await expect(workspaceRow).toHaveCount(0);
    await expect(page.getByTestId("project-page-screen")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("project-folded.png") });
    await chevron.tap();
    await expect(workspaceRow).toHaveCount(1);

    const name = page
      .locator('[data-testid^="sidebar-project-name-"]:visible')
      .filter({ hasText: project.projectDisplayName });
    await name.tap();

    const screen = page.getByTestId("project-page-screen");
    await expect(screen).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/project\?key=/);
    await expect(screen.getByTestId(`project-page-manager-${manager.id}`)).toContainText(
      "Page manager",
    );
    const now = screen.getByTestId("project-page-now");
    await expect(now).toContainText("Goal: ship the project page.", { timeout: 30_000 });
    await expect(now).toContainText("Left: Q547 pick the chip hold (you)");
    await expect(screen.getByTestId(`project-page-subagent-${subagent.id}`)).toContainText(
      "Page helper",
    );
    await expect(screen.getByTestId("project-page-file-page-brief.md")).toBeVisible({
      timeout: 30_000,
    });
    // Opening the page closes the phone sidebar; the page then fills the screen from the left edge.
    await expect(page.getByTestId("agent-list-backdrop")).toBeHidden();
    await expect.poll(async () => (await screen.boundingBox())?.x).toBe(0);
    await page.screenshot({ path: test.info().outputPath("project-page.png"), fullPage: true });

    await screen.getByTestId(`project-page-open-manager-${manager.id}`).tap();
    await expect(page).toHaveURL(new RegExp(`/workspace/${project.workspaceId}`), {
      timeout: 30_000,
    });

    // Holding the name still opens the project menu, whose first row opens the page again.
    await openMobileAgentSidebar(page);
    await longPress(page, name);
    const menuItem = page.locator('[data-testid^="sidebar-project-menu-open-page-"]:visible');
    await expect(menuItem).toBeVisible({ timeout: 10_000 });
    await menuItem.tap();
    await expect(page.getByTestId("project-page-screen")).toBeVisible({ timeout: 30_000 });
  } finally {
    await project?.cleanup();
  }
});
