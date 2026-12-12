import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";
import { expectWorkspaceAbsentFromSidebar } from "../support/helpers/sidebar";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

// Save before archive (owner decisions q298, q401, q402): archiving a workspace whose chat still
// lists open work asks to save it first. Save sends the chat the save prompt and archives only on
// its RETIRE reply with `Sure: yes`; any other reply keeps the workspace, marked "Not saved", and
// ⋯ › Archive now archives it anyway. See docs/save-before-archive.md.

const OPEN_REPLY = [
  "The fork build is green.",
  "",
  "Done: no, because the install is yours.",
  "",
  "Left to do:",
  "- **You:** install the Mac app (C4);",
  "- **Me:** open the upstream PR.",
].join("\n");

const RETIRE_REPLY = [
  "Saved the decisions and the two to-dos.",
  "",
  "RETIRE 1a2b3c4d",
  "Sure: yes",
].join("\n");

const NO_RETIRE_REPLY = "I wrote the notes down.";

async function seedOpenChat(prefix: string, saveReply: string) {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Fork build",
    initialPrompt: "Run the fork build.",
    featureValues: { mockAssistantResponses: [OPEN_REPLY, saveReply] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  return workspace;
}

async function openArchiveFromMenu(page: Page, workspaceId: string) {
  const key = `${getServerId()}:${workspaceId}`;
  await page.getByTestId(`sidebar-workspace-kebab-${key}`).tap();
  const item = page.getByTestId(`sidebar-workspace-menu-archive-${key}`);
  await expect(item).toBeVisible();
  return item;
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Save, then archive archives the workspace once the chat replies RETIRE", async ({
    page,
  }) => {
    const workspace = await seedOpenChat("save-archive-ok-", RETIRE_REPLY);
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);

      await (await openArchiveFromMenu(page, workspace.workspaceId)).tap();
      const box = page.getByTestId("save-before-archive");
      await expect(box).toBeVisible({ timeout: 10_000 });
      await expect(box).toContainText("Archive “main”?");
      // The sheet renders its body outside the element that carries the test id.
      await expect(page.getByText("Its last reply still lists open work:")).toBeVisible();
      await expect(page.getByText("You: install the Mac app (C4);")).toBeVisible();
      await expect(page.getByText("Me: open the upstream PR.")).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("save-before-archive-box-phone.png") });

      await page.getByTestId("save-before-archive-save").tap();
      await expect(page.getByText("Its last reply still lists open work:")).toHaveCount(0);
      await expectWorkspaceAbsentFromSidebar(page, workspace.workspaceId);
      await page.screenshot({ path: test.info().outputPath("save-before-archive-done-phone.png") });
    } finally {
      await workspace.cleanup();
    }
  });

  test("a reply without RETIRE keeps the workspace, Not saved, and Archive now archives it", async ({
    page,
  }) => {
    const workspace = await seedOpenChat("save-archive-fail-", NO_RETIRE_REPLY);
    const key = `${getServerId()}:${workspace.workspaceId}`;
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);

      await (await openArchiveFromMenu(page, workspace.workspaceId)).tap();
      await page.getByTestId("save-before-archive-save").tap();
      await expect(page.getByText("Its last reply still lists open work:")).toHaveCount(0);

      await expect(page.getByTestId(`sidebar-workspace-archive-save-${key}`)).toHaveText(
        "Not saved",
        { timeout: 30_000 },
      );
      await expect(page.getByTestId("app-toast-message")).toContainText(
        "was not saved: Fork build replied without RETIRE.",
      );
      await expect(page.getByTestId(`sidebar-workspace-row-${key}`)).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("save-before-archive-failed-phone.png"),
      });

      const item = await openArchiveFromMenu(page, workspace.workspaceId);
      await expect(item).toContainText("Archive now");
      await item.tap();
      await expect(page.getByTestId("save-before-archive")).toHaveCount(0);
      await expectWorkspaceAbsentFromSidebar(page, workspace.workspaceId);
    } finally {
      await workspace.cleanup();
    }
  });

  test("Cancel keeps the workspace and sends the chat nothing", async ({ page }) => {
    const workspace = await seedOpenChat("save-archive-cancel-", RETIRE_REPLY);
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);

      await (await openArchiveFromMenu(page, workspace.workspaceId)).tap();
      await page.getByTestId("save-before-archive-cancel").tap();
      await expect(page.getByTestId("save-before-archive")).toHaveCount(0);
      await expect(
        page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`),
      ).toBeVisible();
      await expect(
        page.getByTestId(
          `sidebar-workspace-archive-save-${getServerId()}:${workspace.workspaceId}`,
        ),
      ).toHaveCount(0);
    } finally {
      await workspace.cleanup();
    }
  });
});
