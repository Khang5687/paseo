import { expect, test, type Page } from "../support/fixtures";
import { createMockIdleAgent } from "../support/helpers/archive-tab";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

const UPRIGHT = { width: 820, height: 1180 };
const SIDEWAYS = { width: 1180, height: 820 };

test.use({ viewport: SIDEWAYS, isMobile: true, hasTouch: true });

async function expectChatWidth(page: Page, width: number): Promise<void> {
  await expect(page.getByTestId("workspace-pane-main").filter({ visible: true })).toHaveCSS(
    "width",
    `${width}px`,
  );
}

test("an upright tablet slides the chat list over a full-width chat", async ({ page }) => {
  const workspace = await seedWorkspace({ repoPrefix: "sidebar-upright-tablet-" });
  try {
    await createMockIdleAgent(workspace.client, {
      cwd: workspace.workspaceDirectory,
      workspaceId: workspace.workspaceId,
      title: "Upright tablet chat",
    });
    await gotoWorkspace(page, workspace.workspaceId);
    const row = page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`);
    await expect(row).toBeInViewport({ timeout: 30_000 });
    await expectChatWidth(page, SIDEWAYS.width - 320);

    await page.setViewportSize(UPRIGHT);
    await expect(row).not.toBeInViewport();
    await expectChatWidth(page, UPRIGHT.width);

    await page.getByRole("button", { name: "Open menu", exact: true }).tap();
    await expect(row).toBeInViewport();
    await expectChatWidth(page, UPRIGHT.width);

    await row.tap();
    await expect(row).not.toBeInViewport();

    // The list comes back beside the chat: opening it upright left the saved choice alone.
    await page.setViewportSize(SIDEWAYS);
    await expect(row).toBeInViewport();
    await expectChatWidth(page, SIDEWAYS.width - 320);
  } finally {
    await workspace.cleanup();
  }
});
