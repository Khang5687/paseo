import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import { test, expect, type Page } from "../support/fixtures";
import { connectSeedClient } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { createTempGitRepo } from "../support/helpers/workspace";
import { openChangesPanel, waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";

const cleanupTasks: Array<() => Promise<void>> = [];

test.afterEach(async () => {
  for (const task of cleanupTasks.splice(0)) await task();
});

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" });
}

const committedFiles = (repo: string) =>
  git(repo, "show", "--format=", "--name-only", "HEAD").split("\n").filter(Boolean).sort();
const newFiles = (repo: string) =>
  git(repo, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean).sort();

async function createRepoWithOneChange(): Promise<string> {
  const repo = await createTempGitRepo("commit-new-files-", {
    files: [{ path: "known.ts", content: "export const known = 1;\n" }],
  });
  cleanupTasks.push(repo.cleanup);
  await writeFile(path.join(repo.path, "known.ts"), "export const known = 2;\n");
  return repo.path;
}

async function openWorkspace(page: Page, repo: string): Promise<void> {
  const client = await connectSeedClient();
  cleanupTasks.push(() => client.close());
  const created = await client.createWorkspace({ source: { kind: "directory", path: repo } });
  if (!created.workspace) throw new Error(created.error ?? `Failed to create workspace ${repo}`);
  await page.goto(buildHostWorkspaceRoute(getServerId(), created.workspace.id));
}

async function tapCommitOnPhone(page: Page): Promise<void> {
  await page.getByTestId("workspace-explorer-toggle").first().click();
  const changesTab = page.getByTestId("workspace-tab-changes_tree").filter({ visible: true });
  await expect(changesTab).toBeVisible({ timeout: 30_000 });
  await changesTab.click();
  const explorer = page.getByTestId("workspace-explorer-sidebar").filter({ visible: true });
  await explorer.getByTestId("changes-actions-menu-trigger").click({ timeout: 30_000 });
  await page.getByTestId("changes-menu-commit").click();
}

test("Commit asks about new files on a phone and takes only the ticked one", async ({ page }) => {
  const repo = await createRepoWithOneChange();
  await writeFile(path.join(repo, "mine.ts"), "export const mine = 1;\n");
  await writeFile(path.join(repo, "from another chat.ts"), "export const other = 1;\n");
  await page.setViewportSize({ width: 360, height: 792 });
  await openWorkspace(page, repo);
  await tapCommitOnPhone(page);

  const mine = page.getByRole("checkbox", { name: "mine.ts", exact: true });
  await expect(mine).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "from another chat.ts" })).not.toBeChecked();
  const commit = page.getByTestId("commit-new-files-commit");
  await expect(commit).toHaveText("Commit 1 file");

  await writeFile(path.join(repo, "late.ts"), "export const late = 1;\n");
  await mine.click();
  await expect(commit).toHaveText("Commit 2 files");
  await commit.click();

  await expect
    .poll(() => committedFiles(repo), { timeout: 30_000 })
    .toEqual(["known.ts", "mine.ts"]);
  expect(newFiles(repo)).toEqual(["from another chat.ts", "late.ts"]);
  await expect(commit).toBeHidden();
});

test("Commit stays one click when Git knows every file", async ({ page }) => {
  const repo = await createRepoWithOneChange();
  await page.setViewportSize({ width: 1400, height: 900 });
  await openWorkspace(page, repo);
  await waitForWorkspaceTabsVisible(page);
  await openChangesPanel(page);
  const primary = page.getByTestId("changes-primary-cta");
  await expect(primary).toHaveAccessibleName("Commit", { timeout: 30_000 });

  await primary.click();

  await expect.poll(() => committedFiles(repo), { timeout: 30_000 }).toEqual(["known.ts"]);
  await expect(page.getByTestId("commit-new-files-commit")).toHaveCount(0);
});
