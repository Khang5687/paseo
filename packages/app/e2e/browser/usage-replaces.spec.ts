import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { qaScreenshot } from "../support/helpers/context-window";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { openPhoneMoreSheet } from "../support/helpers/phone-sidebar";
import { pluginRequirements } from "../support/helpers/plugin-fixture";
import { seedSidebarFooterPreferences } from "../support/helpers/sidebar-nav-settings";
import {
  openCompactSidebar,
  openUsageFromItem,
  usageModal,
} from "../support/helpers/usage-sidebar-item";

/**
 * A real plugin on the worker's daemon with two usage sources: "harness" plays a built-in source
 * that lists the logins that are on, "every" lists every login of one provider and says it repeats
 * the harness cards of that provider.
 */
async function installReplacingUsage() {
  const directory = await mkdtemp(path.join(tmpdir(), "usage-replaces-"));
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  const cleanup = async () => {
    try {
      await client.removePlugin("usage-replaces");
      await client.patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false });
    } finally {
      await client.close();
      await rm(directory, { recursive: true, force: true });
    }
  };
  try {
    await writeFile(
      path.join(directory, "paseo-plugin.json"),
      JSON.stringify({ id: "usage-replaces", requirements: pluginRequirements }),
    );
    await writeFile(
      path.join(directory, "index.server.ts"),
      `
import { z } from "zod";
const input = z.object({ key: z.string() });
const fetch = async () => ({ status: "available", windows: [{ id: "weekly", label: "Weekly", usedPct: 30 }] });
const accounts = (keys) => keys.map((key) => ({ key, label: key.split(".")[1] + "@example.com", input: { key } }));
export default function contribute(server) {
  server.registerUsageSource({ id: "harness", label: "Harness", input, fetch,
    discover: async () => accounts(["anthropic.on", "kiro.power"]),
  });
  server.registerUsageSource({ id: "every", label: "Every login", input, fetch,
    replaces: [{ sourceId: "harness", accountKeyPrefix: "anthropic." }],
    discover: async () => accounts(["anthropic.on", "anthropic.off"]),
  });
  return () => {};
}`,
    );
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installPluginSource({ source: directory });
    return { cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

test.beforeEach(async ({ page }) => {
  await seedSidebarFooterPreferences(page, [{ key: "usage", visible: true }]);
});

for (const layout of [
  { name: "desktop", viewport: { width: 1000, height: 800 }, compact: false },
  { name: "phone", viewport: { width: 390, height: 844 }, compact: true },
]) {
  test(`Usage hides the cards another source repeats on ${layout.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    const source = await installReplacingUsage();
    try {
      await page.setViewportSize(layout.viewport);
      await gotoAppShell(page);
      if (layout.compact) {
        await openCompactSidebar(page);
        await openPhoneMoreSheet(page);
      }
      await openUsageFromItem(page);

      const modal = usageModal(page);
      await expect(modal.getByTestId("usage-report-every:anthropic.on")).toBeVisible({
        timeout: 15_000,
      });
      await expect(modal.getByTestId("usage-report-every:anthropic.off")).toBeVisible();
      await expect(modal.getByTestId("usage-report-harness:kiro.power")).toBeVisible();
      await expect(modal.getByTestId("usage-report-harness:anthropic.on")).toHaveCount(0);
      await qaScreenshot(page, `usage-replaces-${layout.name}`);
    } finally {
      await source.cleanup();
    }
  });
}
