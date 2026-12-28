import { expect, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openAgentChat } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openMobileAgentSidebar } from "../support/helpers/sidebar";

// Lab only: pictures of the sidebar rows and tabs, for the code before and after.

const question = (label: string) => [
  "One thing before I build.",
  "",
  `❓ **${label}** - **Icons**: round or square?`,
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
const WORKSPACES: Array<{ title: string; chats: Chat[] }> = [
  {
    title: "School manager",
    chats: [
      ["COSC2539 tutorial 9 quiz", question("Q24")],
      ["Exam study plan guide", PLAIN],
    ],
  },
  {
    title: "Ôn thi cuối kỳ",
    chats: [
      ["Trợ lý ôn tập bài kiểm tra cuối kỳ môn An ninh mạng", question("Q25")],
      ["Lịch học", question("Q26")],
      ["Ghi chú", PLAIN],
    ],
  },
  {
    title: "Release helper",
    chats: [
      ["Phone build", COMMAND],
      ["Notes", PLAIN],
    ],
  },
  { title: "One chat that asks", chats: [["One chat that asks", question("Q27")]] },
  { title: "Quiet one", chats: [["Quiet one", PLAIN]] },
];

interface Seeded {
  project: SeededWorkspace;
  workspaces: Array<{ workspaceId: string; ids: string[] }>;
}

async function seedAll(): Promise<Seeded> {
  const project = await seedWorkspace({ repoPrefix: "paseo-", title: WORKSPACES[0].title });
  const seeded: Seeded["workspaces"] = [];
  for (const [index, { title, chats }] of WORKSPACES.entries()) {
    let workspaceId = project.workspaceId;
    if (index > 0) {
      const created = await project.client.createWorkspace({
        source: { kind: "directory", path: project.repoPath, projectId: project.projectId },
        title,
      });
      if (!created.workspace) throw new Error(created.error ?? "no workspace");
      workspaceId = created.workspace.id;
    }
    const ids: string[] = [];
    for (const [chatTitle, reply] of chats) {
      const chat = await project.client.createAgent({
        provider: "mock",
        cwd: project.repoPath,
        workspaceId,
        title: chatTitle,
        modeId: "load-test",
        model: "e2e-fast-stream",
        initialPrompt: "Go.",
        featureValues: { mockAssistantResponses: [reply] },
      });
      await project.client.waitForFinish(chat.id, 30_000);
      ids.push(chat.id);
    }
    seeded.push({ workspaceId, ids });
  }
  return { project, workspaces: seeded };
}

async function brightPicture(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 1200;
    const context = canvas.getContext("2d")!;
    const sky = context.createLinearGradient(0, 0, 1200, 1200);
    sky.addColorStop(0, "#ffe08a");
    sky.addColorStop(0.35, "#ff9ecf");
    sky.addColorStop(0.7, "#8fd3ff");
    sky.addColorStop(1, "#f6ffcf");
    context.fillStyle = sky;
    context.fillRect(0, 0, 1200, 1200);
    context.fillStyle = "rgba(255,255,255,0.75)";
    for (let i = 0; i < 40; i++) {
      context.beginPath();
      context.arc((i * 317) % 1200, (i * 193) % 1200, 20 + ((i * 7) % 60), 0, 7);
      context.fill();
    }
    return canvas.toDataURL("image/png");
  });
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

const SCREENS = [
  { name: "mac", viewport: { width: 1280, height: 800 }, touch: false, sizes: [14] },
  { name: "phone", viewport: { width: 360, height: 792 }, touch: true, sizes: [15, 18] },
  { name: "ipad", viewport: { width: 1133, height: 744 }, touch: true, sizes: [15] },
];

for (const screen of SCREENS) {
  for (const size of screen.sizes) {
    for (const look of ["light", "dark", "picture"] as const) {
      test.describe(`${screen.name} ${size} ${look}`, () => {
        test.describe.configure({ timeout: 180_000, retries: 0 });
        test.use({
          viewport: screen.viewport,
          isMobile: screen.touch,
          hasTouch: screen.touch,
          deviceScaleFactor: 2,
        });

        test("pictures", async ({ page }) => {
          const shoot = (name: string) =>
            page.screenshot({
              path: test.info().outputPath(`${screen.name}-${size}-${look}-${name}.png`),
            });
          await page.addInitScript(
            ({ theme, uiBaseFontSize }) => {
              const key = "@paseo:app-settings";
              const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
              localStorage.setItem(key, JSON.stringify({ ...kept, theme, uiBaseFontSize }));
            },
            { theme: look === "light" ? "light" : "dark", uiBaseFontSize: size },
          );
          const seeded = await seedAll();
          try {
            if (look === "picture") {
              await page.goto("/settings/appearance");
              const add = page.getByTestId("settings-background-add");
              await expect(add).toBeVisible({ timeout: 60_000 });
              const chooser = page.waitForEvent("filechooser");
              await add.click();
              const buffer = await brightPicture(page);
              await (
                await chooser
              ).setFiles({ name: "bright.png", mimeType: "image/png", buffer });
              await expect(page.getByTestId("settings-background-undo")).toBeVisible({
                timeout: 15_000,
              });
              await page.waitForTimeout(1500);
            }
            await gotoAppShell(page);
            const [school] = seeded.workspaces;
            const { workspaceId } = school;
            await openAgentChat(page, { workspaceId, agentId: school.ids[0] });
            await openAgentChat(page, { workspaceId, agentId: school.ids[1] });
            if (screen.name === "phone") {
              await openMobileAgentSidebar(page);
            }
            const row = page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspaceId}`);
            await expect(row).toBeVisible({ timeout: 30_000 });
            await page.waitForTimeout(4000);
            await shoot("1-sidebar");
            const client = seeded.project.client as unknown as {
              fetchAgents(input: object): Promise<{ entries: Array<{ agent: Record<string, unknown> }> }>;
              fetchWorkspaces(input: object): Promise<{ entries: Array<Record<string, unknown>> }>;
            };
            if (look === "light" && screen.name === "mac") {
              for (const { agent } of (await client.fetchAgents({})).entries) {
                const { title, status, requiresAttention, attentionReason, awaitingAnswer } = agent;
                const { openQuestions, ownerTodos } = agent;
                console.log(
                  `ROW DUMP ${JSON.stringify({ title, status, requiresAttention, attentionReason, awaitingAnswer, openQuestions, ownerTodos })}`,
                );
              }
              for (const { name, status, commandsOnly, askedBy } of (await client.fetchWorkspaces({}))
                .entries) {
                console.log(`ROW DUMP ${JSON.stringify({ name, status, commandsOnly, askedBy })}`);
              }
            }
            const rows = page.locator('[data-testid^="sidebar-workspace-row-"]');
            for (const box of await rows.all()) {
              const { height } = (await box.boundingBox())!;
              const label = await box.getAttribute("aria-label");
              console.log(`ROW ${screen.name} ${size} ${look} ${height} ${label}`);
            }

            const asker = page.getByTestId(
              `sidebar-workspace-asker-${getServerId()}:${workspaceId}`,
            );
            if (!(await asker.count())) {
              if (screen.name === "phone") {
                await row.tap();
                await page.waitForTimeout(800);
                await page
                  .getByTestId("workspace-tab-switcher-trigger")
                  .filter({ visible: true })
                  .tap();
                await page.waitForTimeout(800);
                await shoot("2-tabs");
              }
              return;
            }
            if (screen.name === "mac") {
              await asker.hover();
              await page.waitForTimeout(500);
              await shoot("2-hover");
            }
            if (screen.touch) await asker.tap();
            else await asker.click();
            await page.waitForTimeout(1500);
            await shoot("3-after-tap");
            if (screen.name === "phone") {
              await page
                .getByTestId("workspace-tab-switcher-trigger")
                .filter({ visible: true })
                .tap();
              await page.waitForTimeout(800);
              await shoot("4-tabs");
            }
          } finally {
            await seeded.project.cleanup();
          }
        });
      });
    }
  }
}
