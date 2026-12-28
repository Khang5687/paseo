import { expect, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenter } from "../support/helpers/command-center";
import { openAgentChat } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { openMobileAgentSidebar } from "../support/helpers/sidebar";
import { selectSidebarStatusGrouping } from "../support/helpers/sidebar";

// Lab only: every place that draws a workspace's mark, for the code before and after.

const QUESTION = [
  "One thing before I build.",
  "",
  "❓ **Q24** - **Icons**: round or square?",
  "",
  "➡️ square",
].join("\n");
const COMMAND = [
  "The build is ready.",
  "",
  "C1: prints a hello line",
  "```bash",
  "echo hello",
  "```",
  "",
  "Left to do:",
  "- **You:** run C1 (prints a hello line).",
].join("\n");
const PLAIN = "All done here.";

type Chat = [title: string, reply: string];
interface Row {
  workspaceId: string;
  ids: string[];
}

async function addChats(project: SeededWorkspace, workspaceId: string, chats: Chat[]) {
  const ids: string[] = [];
  for (const [title, reply] of chats) {
    const chat = await project.client.createAgent({
      provider: "mock",
      cwd: project.repoPath,
      workspaceId,
      title,
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Go.",
      featureValues: { mockAssistantResponses: [reply] },
    });
    await project.client.waitForFinish(chat.id, 30_000);
    ids.push(chat.id);
  }
  return { workspaceId, ids };
}

async function addRow(project: SeededWorkspace, title: string, chats: Chat[]): Promise<Row> {
  const created = await project.client.createWorkspace({
    source: { kind: "directory", path: project.repoPath, projectId: project.projectId },
    title,
  });
  if (!created.workspace) throw new Error(created.error ?? "no workspace");
  return addChats(project, created.workspace.id, chats);
}

async function setLook(page: Page, theme: string, uiBaseFontSize: number) {
  await page.addInitScript(
    (look) => {
      const key = "@paseo:app-settings";
      const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...kept, ...look }));
    },
    { theme, uiBaseFontSize },
  );
}

const open = (page: Page, row: Row, index = row.ids.length - 1) =>
  openAgentChat(page, { workspaceId: row.workspaceId, agentId: row.ids[index] });

for (const theme of ["light", "dark"] as const) {
  test.describe(`mac ${theme}`, () => {
    test.describe.configure({ timeout: 240_000, retries: 0 });
    test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });

    test("pictures", async ({ page }) => {
      const shoot = (name: string) =>
        page.screenshot({ path: test.info().outputPath(`mac-${theme}-${name}.png`) });
      await setLook(page, theme, 14);
      const project = await seedWorkspace({ repoPrefix: "paseo-", title: "Quiet one" });
      try {
        const quiet = await addChats(project, project.workspaceId, [["Quiet one", PLAIN]]);
        const release = await addRow(project, "Release helper", [
          ["Phone build", COMMAND],
          ["Notes", PLAIN],
        ]);
        await gotoAppShell(page);
        await open(page, release);
        await open(page, quiet);
        await selectSidebarStatusGrouping(page);
        await page.waitForTimeout(2500);
        await shoot("1-group-only-commands");

        const school = await addRow(project, "School manager", [["Tutorial quiz", QUESTION]]);
        await open(page, school);
        await open(page, quiet);
        await page.waitForTimeout(2500);
        await shoot("2-group-with-question");

        const panel = await openCommandCenter(page);
        await page.waitForTimeout(1000);
        await shoot("3-palette");
        await panel.getByTestId("command-center-input").fill("Switch recent workspace");
        await page.waitForTimeout(500);
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("workspace-switcher-hud")).toBeVisible();
        await page.waitForTimeout(800);
        await shoot("4-switcher");
        await page.keyboard.press("Escape");

        await page.goto("/needs-you");
        const openChat = page.getByTestId(`needs-you-open-${release.workspaceId}`);
        await expect(openChat).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(1500);
        await shoot("5-needs-you");
        await openChat.click();
        await page.waitForTimeout(3000);
        await shoot("6-open-chat");

        await page.setViewportSize({ width: 1920, height: 1000 });
        await page.waitForTimeout(2000);
        await shoot("7-watch-column");
      } finally {
        await project.cleanup();
      }
    });
  });

  for (const size of [15, 18]) {
    test.describe(`phone ${size} ${theme}`, () => {
      test.describe.configure({ timeout: 240_000, retries: 0 });
      test.use({
        viewport: { width: 360, height: 792 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      });

      test("pictures", async ({ page }) => {
        const shoot = (name: string) =>
          page.screenshot({ path: test.info().outputPath(`phone-${size}-${theme}-${name}.png`) });
        await setLook(page, theme, size);
        const project = await seedWorkspace({ repoPrefix: "paseo-", title: "Quiet one" });
        try {
          const quiet = await addChats(project, project.workspaceId, [["Quiet one", PLAIN]]);
          const release = await addRow(project, "Release helper", [
            ["Phone build", COMMAND],
            ["Notes", PLAIN],
          ]);
          await gotoAppShell(page);
          await open(page, release);
          await open(page, quiet);
          await openMobileAgentSidebar(page);
          await page.waitForTimeout(2500);
          await shoot("1-next-for-you");
          await page.getByTestId("sidebar-search").filter({ visible: true }).first().tap();
          await page.waitForTimeout(1500);
          await shoot("2-palette");

          await page.goto("/needs-you");
          const openChat = page.getByTestId(`needs-you-open-${release.workspaceId}`);
          await expect(openChat).toBeVisible({ timeout: 30_000 });
          await page.waitForTimeout(1500);
          await shoot("3-needs-you");
          await openChat.tap();
          await page.waitForTimeout(3000);
          await shoot("4-open-chat");
        } finally {
          await project.cleanup();
        }
      });
    });
  }
}
