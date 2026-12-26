import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { visibleComposerLocator } from "../support/helpers/composer";
import { clickNewChat } from "../support/helpers/launcher";
import { openChangesTreePanel } from "../support/helpers/workspace-tabs";

const ON_ITS_SIDE = { width: 1180, height: 820 };
const UPRIGHT = { width: 820, height: 1180 };

test.use({ viewport: ON_ITS_SIDE, hasTouch: true });

function visible(page: Page, testId: string): Locator {
  return page.getByTestId(testId).filter({ visible: true });
}

function changedFileRow(page: Page, name: string): Locator {
  return visible(page, "changes-tree-panel").getByText(name, { exact: true });
}

/** Three changed files, in the order the tree lists them: src/alpha.ts, src/beta.ts, README.md. */
async function changeThreeFiles(repoPath: string): Promise<void> {
  await mkdir(path.join(repoPath, "src"), { recursive: true });
  await writeFile(path.join(repoPath, "src/alpha.ts"), "export const alpha = 1;\n");
  await writeFile(path.join(repoPath, "src/beta.ts"), "export const beta = 1;\n");
  await appendFile(path.join(repoPath, "README.md"), "one more line\n");
}

async function widthOf(locator: Locator): Promise<number> {
  return Math.round((await locator.boundingBox())?.width ?? 0);
}

test("a changed file opens beside the chat on an iPad on its side", async ({
  page,
  withWorkspace,
}) => {
  const workspace = await withWorkspace();
  await changeThreeFiles(workspace.repoPath);
  await workspace.navigateTo();
  await clickNewChat(page);
  await expect(visibleComposerLocator(page)).toBeVisible({ timeout: 30_000 });
  await openChangesTreePanel(page);
  await expect(changedFileRow(page, "alpha.ts")).toBeVisible({ timeout: 30_000 });
  await expect(visible(page, "sidebar-footer")).toBeVisible();

  await changedFileRow(page, "alpha.ts").tap();

  const reader = visible(page, "changed-file-reader");
  await expect(reader).toBeVisible();
  await expect(visible(page, "changed-file-reader-name")).toHaveText("alpha.ts");
  await expect(visible(page, "changed-file-reader-position")).toHaveText("1 of 3");
  await expect(visible(page, "changed-file-reader-previous")).toBeDisabled();
  await expect(visibleComposerLocator(page)).toBeVisible();
  await expect(visible(page, "sidebar-footer")).toHaveCount(0);
  await expect(visible(page, "changes-tree-panel")).toHaveCount(0);
  expect(await widthOf(visible(page, "folded-project-rail"))).toBe(52);
  await expect.poll(() => widthOf(reader)).toBe(640);

  await visible(page, "changed-file-reader-next").tap();
  await expect(visible(page, "changed-file-reader-name")).toHaveText("beta.ts");
  await expect(visible(page, "changed-file-reader-position")).toHaveText("2 of 3");

  await page.setViewportSize(UPRIGHT);
  await expect(reader).toHaveCount(0);
  const diffTab = visible(page, "working-diff-panel");
  await expect(diffTab).toBeVisible();
  const read = visible(page, "changes-tree-panel").locator('[aria-selected="true"]');
  await expect(read).toContainText("beta.ts");
  await page.setViewportSize(ON_ITS_SIDE);
  await expect(visible(page, "changed-file-reader-name")).toHaveText("beta.ts");
  await expect(diffTab).toHaveCount(0);
  await expect(visibleComposerLocator(page)).toBeVisible();

  await visible(page, "changed-file-reader-close").tap();
  await expect(reader).toHaveCount(0);
  await expect(visible(page, "changes-tree-panel")).toBeVisible();
  await expect(visible(page, "sidebar-footer")).toBeVisible();
  await expect(visible(page, "folded-project-rail")).toHaveCount(0);
  // The list marks the file read last, not the one tapped first.
  const marked = visible(page, "changes-tree-panel").locator('[aria-selected="true"]');
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText("beta.ts");
});

test("a changed file still opens as a tab on an upright iPad", async ({ page, withWorkspace }) => {
  const workspace = await withWorkspace();
  await changeThreeFiles(workspace.repoPath);
  await workspace.navigateTo();
  await page.setViewportSize(UPRIGHT);
  await openChangesTreePanel(page);

  await changedFileRow(page, "alpha.ts").tap();

  await expect(visible(page, "working-diff-panel").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("changed-file-reader")).toHaveCount(0);
});
