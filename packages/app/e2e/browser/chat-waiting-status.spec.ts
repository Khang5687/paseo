import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

// Everything that asks you is the Asks you dot colour: purple by default, orange when
// Settings > Appearance > Dot colours says so. A chat that waits only on a command you run
// is the Command waiting colour instead: teal by default (owner Q604).

// theme.colors.palette.purple[500] and palette.orange[600].
const ASKING_PURPLE = "rgb(168, 85, 247)";
const ASKING_ORANGE = "rgb(234, 88, 12)";
// Default teal: #0d9488 on a light scheme, #2dd4bf on a dark one.
const COMMAND_TEAL_LIGHT = "rgb(13, 148, 136)";
const COMMAND_TEAL_DARK = "rgb(45, 212, 191)";

const COMMAND_REPLY = [
  "The build is ready.",
  "",
  "C1: prints a hello line",
  "```bash",
  "echo hello-from-dots",
  "```",
  "",
  "Left to do:",
  "- **You:** run C1 (prints a hello line).",
].join("\n");

const QUESTION_REPLY = [
  "One thing before I build.",
  "",
  "❓ **Q300** - **Icons**: round or square?",
  "",
  "➡️ square",
].join("\n");

async function seedChat(
  prefix: string,
  agent: { prompt: string; responses?: string[] },
): Promise<{ workspace: SeededWorkspace; agentId: string }> {
  const workspace = await seedWorkspace({ repoPrefix: prefix });
  try {
    const created = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Waiting chat",
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: agent.prompt,
      featureValues: agent.responses ? { mockAssistantResponses: agent.responses } : undefined,
    });
    await workspace.client.waitForFinish(created.id, 30_000);
    return { workspace, agentId: created.id };
  } catch (error) {
    await workspace.cleanup();
    throw error;
  }
}

function workspaceRow(page: Page, workspace: SeededWorkspace): Locator {
  return page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`);
}

async function shot(page: Page, name: string, target?: Locator): Promise<void> {
  const path = test.info().outputPath(name);
  await (target ?? page).screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/** The settings store writes to localStorage a moment after a tap; wait for it. */
async function expectSavedSettings(page: Page, fragment: string): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("@paseo:app-settings")))
    .toContain(fragment);
}

test.describe("Chat asking color", () => {
  test.describe.configure({ timeout: 180_000 });

  test.describe("desktop", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("a chat asking you is the same purple on its row and its questions pill", async ({
      page,
    }) => {
      const { workspace, agentId } = await seedChat("chat-waiting-asks-", {
        prompt: "Plan the icons.",
        responses: [QUESTION_REPLY],
      });
      try {
        await gotoAppShell(page);
        const row = workspaceRow(page, workspace);
        const alert = row.getByTestId("workspace-status-indicator-needs_input");
        await expect(alert).toBeVisible({ timeout: 30_000 });
        await expect(alert.locator("svg")).toHaveCSS("fill", ASKING_PURPLE);
        await shot(page, "desktop-row-asking.png", row);

        await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
        const pill = page.getByTestId("open-questions-pill");
        await expect(pill).toContainText("1 open question", { timeout: 30_000 });
        const mark = page.getByTestId("open-questions-pill-segment-0").locator("div").first();
        await expect(mark).toHaveCSS("background-color", ASKING_PURPLE);
        await shot(page, "desktop-footer-asking.png", pill);
      } finally {
        await workspace.cleanup();
      }
    });

    test("a chat that waits only on a command is teal, not the asking purple", async ({ page }) => {
      const { workspace } = await seedChat("chat-waiting-command-", {
        prompt: "Build it.",
        responses: [COMMAND_REPLY],
      });
      try {
        await gotoAppShell(page);
        const row = workspaceRow(page, workspace);
        const mark = row.getByTestId("workspace-status-indicator-needs_command");
        await expect(mark).toBeVisible({ timeout: 30_000 });
        await expect(mark.locator("svg")).toHaveCSS("fill", COMMAND_TEAL_LIGHT);
        await expect(row.getByTestId("workspace-status-indicator-needs_input")).toHaveCount(0);
        await shot(page, "desktop-sidebar-command-teal.png");

        // The System theme follows the OS; on a dark scheme the swatch takes its dark value.
        await page.emulateMedia({ colorScheme: "dark" });
        await expect(mark.locator("svg")).toHaveCSS("fill", COMMAND_TEAL_DARK);
        await shot(page, "desktop-sidebar-command-teal-dark.png");
      } finally {
        await workspace.cleanup();
      }
    });
  });

  test.describe("phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("Dot colours Asks you Orange turns the asking row and pill orange, picked by tapping", async ({
      page,
    }) => {
      const { workspace } = await seedChat("chat-waiting-orange-", {
        prompt: "Plan the icons.",
        responses: [QUESTION_REPLY],
      });
      try {
        await page.goto("/settings/appearance");
        await page.getByTestId("dot-color-toggle-asksYou").tap();
        await expect(page.getByTestId("dot-color-swatches-asksYou")).toBeVisible();
        await shot(page, "phone-settings-dot-colours-open.png");
        await page.getByTestId("dot-color-swatch-asksYou-orange").tap();
        await expectSavedSettings(page, '"asksYou":"orange"');
        await page.emulateMedia({ colorScheme: "dark" });
        await shot(page, "phone-settings-dot-colours-orange-dark.png");
        await page.emulateMedia({ colorScheme: "light" });

        await gotoAppShell(page);
        await page.getByRole("button", { name: "Open menu", exact: true }).tap();
        const row = workspaceRow(page, workspace);
        const alert = row.getByTestId("workspace-status-indicator-needs_input");
        await expect(alert).toBeVisible({ timeout: 30_000 });
        await expect(alert.locator("svg")).toHaveCSS("fill", ASKING_ORANGE);
        await shot(page, "phone-sidebar-asking-orange.png");

        await row.tap();
        const mark = page.getByTestId("open-questions-pill-segment-0").locator("div").first();
        await expect(mark).toHaveCSS("background-color", ASKING_ORANGE, { timeout: 30_000 });
        await shot(page, "phone-footer-asking-orange.png");
      } finally {
        await workspace.cleanup();
      }
    });
  });
});
