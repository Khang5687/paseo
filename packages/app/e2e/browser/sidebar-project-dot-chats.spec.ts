import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openMobileAgentSidebar } from "../support/helpers/sidebar";
import { seedParentWithCrossWorkspaceSubagent } from "../support/helpers/subagents";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

// Who is behind the dots: a project's menu (and the rail's hover card) lists every chat behind its
// status dots, also a subagent workspace folded under its thread's row, and opens it in one tap.

interface Seeded {
  project: SeededWorkspace;
  other: SeededWorkspace;
  prefix: string;
  childKey: string;
  childWorkspaceId: string;
}

async function seedFoldedSubagent(prefix: string): Promise<Seeded> {
  const project = await seedWorkspace({ repoPrefix: `${prefix}main-`, title: "Thread" });
  // The strip shows from two projects on.
  const other = await seedWorkspace({ repoPrefix: `${prefix}other-`, title: "Other" });
  const pair = await seedParentWithCrossWorkspaceSubagent(project, {
    parentTitle: "Orchestrator",
    childTitle: "Website helper",
  });
  return {
    project,
    other,
    prefix: `${prefix}main-`,
    childKey: `${getServerId()}:${pair.child.workspaceId}`,
    childWorkspaceId: pair.child.workspaceId,
  };
}

async function cleanup(seeded: Seeded) {
  await seeded.project.cleanup();
  await seeded.other.cleanup();
}

function expectChatOpened(page: Page, seeded: Seeded) {
  return expect(page).toHaveURL((url) =>
    url.pathname.endsWith(`/workspace/${seeded.childWorkspaceId}`),
  );
}

test("hovering a project's rail icon lists the chats behind its dots and opens one", async ({
  page,
}) => {
  const seeded = await seedFoldedSubagent("dotchats-desktop-");
  try {
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    // The subagent workspace is folded under its thread's row: no row of its own.
    await expect(page.getByTestId(`sidebar-workspace-row-${seeded.childKey}`)).toHaveCount(0);

    const icon = page.locator(
      `[data-testid^="sidebar-project-rail-item-"][aria-label^="${seeded.prefix}"]`,
    );
    await expect(icon).toBeVisible({ timeout: 30_000 });
    await icon.hover();
    const card = page.locator('[data-testid^="sidebar-project-rail-chats-"]').first();
    const row = card.locator(`[data-testid$="-${seeded.childKey}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toContainText("Working");
    await expect(row).toContainText("hidden");
    // Let the card's 80 ms fade-in finish so the screenshot shows it opaque.
    await page.waitForTimeout(200);
    await page.screenshot({ path: test.info().outputPath("dot-chats-desktop.png") });

    await row.hover();
    await row.click();
    await expectChatOpened(page, seeded);
  } finally {
    await cleanup(seeded);
  }
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("holding a project's chip lists the chats behind its dots and opens one", async ({
    page,
  }) => {
    const seeded = await seedFoldedSubagent("dotchats-phone-");
    try {
      await gotoAppShell(page);
      await openMobileAgentSidebar(page);
      await waitForSidebarHydration(page);

      const chip = page.locator(
        `[data-testid^="sidebar-project-chip-item-"][aria-label^="${seeded.prefix}"]`,
      );
      await expect(chip).toBeVisible({ timeout: 30_000 });
      // A long press opens the chip's sheet on a phone; right-click opens the same sheet here.
      await chip.click({ button: "right" });
      const row = page.getByTestId(`sidebar-project-chip-chat-${seeded.childKey}`);
      await expect(row).toBeVisible({ timeout: 30_000 });
      await expect(row).toContainText("Working");
      await expect(row).toContainText("hidden");
      // The sheet slides up: wait for its last row so the screenshot shows the whole menu.
      await expect(page.getByTestId("sidebar-project-chip-reorder")).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath("dot-chats-phone.png") });

      await row.tap();
      await expectChatOpened(page, seeded);
      // The sidebar closes so the chat shows.
      await expect(chip).not.toBeInViewport();
      await page.screenshot({ path: test.info().outputPath("dot-chats-phone-opened.png") });
    } finally {
      await cleanup(seeded);
    }
  });
});
