import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { qaScreenshot } from "../support/helpers/context-window";
import { openPhoneMoreSheet } from "../support/helpers/phone-sidebar";
import {
  approveClientPluginsInUi,
  withInstalledClientPlugins,
} from "../support/helpers/plugin-execution-approval";
import { seedSidebarFooterPreferences } from "../support/helpers/sidebar-nav-settings";
import { installUsageReportsFixture } from "../support/helpers/usage-reports";
import {
  openCompactSidebar,
  openUsageFromItem,
  usageModal,
} from "../support/helpers/usage-sidebar-item";

test.beforeEach(async ({ page }) => {
  await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
});

for (const layout of [
  { name: "desktop", viewport: { width: 1000, height: 800 }, compact: false },
  { name: "phone", viewport: { width: 390, height: 844 }, compact: true },
]) {
  test(`a card's action closes Usage and opens the plugin's screen on ${layout.name}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const probe = {
      id: "usage-manage-probe",
      name: "Accounts probe",
      sidebarTitle: "Accounts probe",
      markerKey: "usage-manage-probe",
    };
    await withInstalledClientPlugins([probe], async () => {
      await installUsageReportsFixture(page, {
        lists: [
          [
            {
              id: "accounts:work",
              account: { label: "work@example.com" },
              fetchedAt: new Date().toISOString(),
              sourceId: "accounts",
              sourceLabel: "Accounts",
              report: {
                status: "available",
                windows: [{ id: "weekly", label: "Weekly", usedPct: 12 }],
              },
              action: { label: "Manage", pluginId: probe.id, screenId: "main" },
            },
          ],
        ],
      });
      await page.setViewportSize(layout.viewport);
      await gotoAppShell(page);
      await approveClientPluginsInUi(page, [probe.id]);
      if (layout.compact) {
        await openCompactSidebar(page);
        await openPhoneMoreSheet(page);
      }
      await openUsageFromItem(page);

      const manage = usageModal(page).getByRole("button", { name: "Manage", exact: true });
      await expect(manage).toBeVisible({ timeout: 10_000 });
      await qaScreenshot(page, `usage-card-action-${layout.name}`);
      await manage.click();

      await expect(usageModal(page)).toHaveCount(0);
      await expect(page.getByText("Accounts probe screen", { exact: true })).toBeVisible();
    });
  });
}
