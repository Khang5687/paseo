import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "../support/fixtures";
import type { Page } from "@playwright/test";
import { openSettingsSection } from "../support/helpers/settings";
import { openFileExplorer } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { answerSaves, installSaveProbe, readSaveProbe } from "../support/helpers/save-location";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";

// Settings > Files > "Ask where to save" is on by default. A browser decides where downloads go,
// so there the switch is disabled and says so; the desktop and phone builds act on it.
test.use({ hasTouch: true });

test("Settings > Files shows Ask where to save on, and a browser says it does nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings/files");

  const section = page.getByTestId("save-location-settings");
  await expect(section).toBeVisible({ timeout: 30_000 });
  const ask = page.getByTestId("save-location-ask");
  await expect(ask.getByText("Ask where to save")).toBeVisible();
  await expect(ask.getByRole("switch")).toBeChecked();
  await expect(ask.getByRole("switch")).toBeDisabled();
  await expect(ask.getByText("Your browser decides where downloads go")).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await expect(section).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("save-location-setting.png") });
});

function explorerEntry(page: Page, name: string) {
  return page.getByTestId("file-explorer-tree-scroll").getByText(name, { exact: true }).first();
}

async function downloadFromExplorer(page: Page, name: string) {
  await explorerEntry(page, name).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Download", exact: true }).click();
}

// Poses as the desktop app: Download hands the bytes to the shell's `files.save` with the
// setting's value, and the toast names the folder and offers Show in folder. The Save dialog and
// the file write are the shell's job (packages/desktop/src/features/file-save.test.ts).
test.describe("Download in the desktop app", () => {
  let workspace: SeededWorkspace;

  test.beforeEach(async () => {
    workspace = await seedWorkspace({ repoPrefix: "save-location-" });
  });

  test.afterEach(async () => {
    await workspace?.cleanup();
  });

  test("asks by default, saves straight to Downloads › Paseo when asking is off", async ({
    page,
  }) => {
    await installSaveProbe(page);
    const fileName = "rapport données.bin";
    const source = Buffer.from([0, 1, 2, 127, 128, 255, 10]);
    await writeFile(join(workspace.workspaceDirectory, fileName), source);
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoWorkspace(page, workspace.workspaceId);
    await openFileExplorer(page);

    // Asking is on: the shell gets ask=true. The owner backs out of the dialog, so no note.
    await downloadFromExplorer(page, fileName);
    await expect.poll(async () => (await readSaveProbe(page)).saves.length).toBe(1);
    await expect(page.getByTestId("download-bar-reveal")).toHaveCount(0);

    // Turn asking off in Settings > Files, then download again.
    await page.locator('[data-testid="sidebar-settings"]:visible').first().click();
    await openSettingsSection(page, "chat");
    const askSwitch = page.getByTestId("save-location-ask").getByRole("switch");
    await expect(askSwitch).toBeChecked({ timeout: 30_000 });
    await askSwitch.click();
    await expect(askSwitch).not.toBeChecked();
    await expect(
      page.getByTestId("save-location-ask").getByText("Turn off to save straight to Downloads"),
    ).toBeVisible();

    const savedPath = "/home/me/Downloads/Paseo/rapport données.bin";
    await answerSaves(page, {
      status: "saved",
      path: savedPath,
      folderLabel: "Downloads › Paseo",
    });
    await gotoWorkspace(page, workspace.workspaceId);
    await openFileExplorer(page);
    await downloadFromExplorer(page, fileName);

    await expect(page.getByText(`${fileName} · Saved to Downloads › Paseo`)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("download-saved-note.png") });
    await page.getByTestId("download-bar-reveal").click();
    await expect.poll(async () => (await readSaveProbe(page)).reveals).toEqual([savedPath]);
    const { saves } = await readSaveProbe(page);
    expect(saves.map(({ fileName: name, ask }) => ({ name, ask }))).toEqual([
      { name: fileName, ask: true },
      { name: fileName, ask: false },
    ]);
    expect(saves[1]?.bytes).toEqual([...source]);
  });
});
