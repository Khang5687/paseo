import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { openPhoneMoreSheet } from "../support/helpers/phone-sidebar";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

// Spend (owner decisions Q282, Q283, Q289): the Spend page lists projects and chats by what they
// cost today and this week; the chat's ⋯ menu says what it spent and can pause it after its turn;
// Settings › Notifications holds the spend warning. See docs/spend.md.

type Width = "phone" | "desktop";
type Press = "tap" | "click";

const TURN_COST_USD = 2.5;

async function seedSpendingChat(prefix: string) {
  const workspace = await seedWorkspace({ repoPrefix: prefix, title: "Spend work" });
  try {
    const created = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Spend chat",
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Do the costly thing.",
      featureValues: {
        mockAssistantResponses: ["Costly thing done.", "Second thing done."],
        mockTurnCostUsd: TURN_COST_USD,
      },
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

async function shot(page: Page, name: string): Promise<void> {
  const path = test.info().outputPath(name);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

async function openSidebar(page: Page, width: Width, press: Press): Promise<void> {
  if (width === "phone") {
    await page.getByRole("button", { name: "Open menu", exact: true })[press]();
  }
}

async function runSpendPageFlow(page: Page, width: Width, press: Press): Promise<void> {
  const { workspace, agentId } = await seedSpendingChat(`spend-page-${width}-`);
  try {
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
    await expect(page.getByText("Costly thing done.")).toBeVisible({ timeout: 30_000 });

    await openSidebar(page, width, press);
    // On the phone Spend is a row of the sidebar's More sheet.
    const spendScope = width === "phone" ? await openPhoneMoreSheet(page) : page;
    await spendScope.getByTestId("sidebar-spend")[press]();
    await expect(page.getByTestId("spend-screen")).toBeVisible({ timeout: 30_000 });

    // Other specs share this daemon, so the totals are theirs too; this project's row is ours.
    const project = page.getByTestId(`spend-project-${workspace.projectId}`);
    await expect(project).toContainText("$2.50", { timeout: 30_000 });
    await expect(page.getByTestId("spend-tab-today")).toContainText("Today ·");
    // The phone sidebar slides shut after the tap; the picture must show the page, not the slide.
    await page.waitForTimeout(400);
    await shot(page, `spend-today-${width}.png`);

    await page.getByTestId("spend-tab-week")[press]();
    await expect(page.getByTestId("spend-tab-week")).toContainText("This week ·");
    await expect(project).toContainText("$2.50");
    await shot(page, `spend-week-${width}.png`);

    await project[press]();
    const chat = page.getByTestId(`spend-chat-${agentId}`);
    await expect(chat).toContainText("Spend chat");
    await expect(chat).toContainText("$2.50");
    await expect(page.getByTestId("spend-back")).toBeVisible();
    await shot(page, `spend-project-${width}.png`);

    await chat[press]();
    await page.waitForURL((url) => url.pathname.includes("/workspace/"), { timeout: 30_000 });
    await expect(page.getByText("Costly thing done.")).toBeVisible({ timeout: 30_000 });
  } finally {
    await workspace.cleanup();
  }
}

async function runMenuAndPauseFlow(page: Page, width: Width, press: Press): Promise<void> {
  const { workspace, agentId } = await seedSpendingChat(`spend-pause-${width}-`);
  try {
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
    await expect(page.getByText("Costly thing done.")).toBeVisible({ timeout: 30_000 });

    const trigger = page.getByTestId("workspace-header-menu-trigger").first();
    await trigger[press]();
    const spendLine = page.getByTestId("workspace-header-spend");
    await expect(spendLine).toBeVisible({ timeout: 30_000 });
    await expect(spendLine).toHaveText("Spent today $2.50 · this week $2.50");
    // The menu fades in (a sheet slides up on the phone); the picture waits for it to settle.
    await page.waitForTimeout(500);
    await shot(page, `spend-menu-${width}.png`);

    await page.getByTestId("workspace-header-pause-chat")[press]();
    await expect(page.getByText("Paused after this turn")).toBeVisible({ timeout: 10_000 });

    await openSidebar(page, width, press);
    const pausedNote = workspaceRow(page, workspace).getByTestId("sidebar-workspace-paused");
    await expect(pausedNote).toHaveText("Paused", { timeout: 30_000 });
    await shot(page, `spend-paused-row-${width}.png`);

    if (width === "phone") {
      await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
    }
    await page.getByTestId("workspace-header-menu-trigger").first()[press]();
    await page.getByTestId("workspace-header-resume-chat")[press]();
    await expect(page.getByText("Resumed")).toBeVisible({ timeout: 10_000 });

    await openSidebar(page, width, press);
    await expect(pausedNote).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await workspace.cleanup();
  }
}

async function runSettingsFlow(page: Page, width: Width, press: Press): Promise<void> {
  const workspace = await seedWorkspace({ repoPrefix: `spend-settings-${width}-` });
  const before = (await workspace.client.getDaemonConfig()).config.spendWarning;
  try {
    await page.goto("/settings/notifications");
    const card = page.getByTestId(`spend-warning-card-${getServerId()}`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.scrollIntoViewIfNeeded();

    const amount = card.getByTestId("spend-warning-amount-input");
    await amount.fill(width === "phone" ? "7.5" : "8");
    await amount.press("Enter");
    const window = card.getByTestId("spend-warning-window-input");
    await card.getByTestId("spend-warning-unit-minutes")[press]();
    // The field shows the window in minutes once the unit switch lands; typing before it would mix.
    await expect(window).toHaveValue(String(before?.windowMinutes ?? 60));
    await window.fill("45");
    await window.press("Enter");

    await expect
      .poll(async () => (await workspace.client.getDaemonConfig()).config.spendWarning, {
        timeout: 15_000,
      })
      .toMatchObject({ amountUsd: width === "phone" ? 7.5 : 8, windowMinutes: 45 });
    await expect(card.getByTestId("spend-warning-enabled-row")).toContainText(
      width === "phone" ? "$7.50 in 45 min" : "$8.00 in 45 min",
    );
    await shot(page, `spend-settings-${width}.png`);
  } finally {
    await workspace.client
      .patchDaemonConfig({
        spendWarning: {
          enabled: before?.enabled ?? true,
          amountUsd: before?.amountUsd ?? 5,
          windowMinutes: before?.windowMinutes ?? 60,
        },
      })
      .catch(() => undefined);
    await workspace.cleanup();
  }
}

test.describe("Spend", () => {
  test.describe.configure({ timeout: 180_000 });

  test.describe("phone width", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("the Spend page lists today and this week, drills into a project, opens a chat", async ({
      page,
    }) => {
      await runSpendPageFlow(page, "phone", "tap");
    });

    test("the chat menu shows its spend, pauses it after the turn, and resumes", async ({
      page,
    }) => {
      await runMenuAndPauseFlow(page, "phone", "tap");
    });

    // One test for both widths: the daemon config is shared, so two workers editing it at once
    // would overwrite each other's values.
    test("the spend warning settings save on the host, at phone then desktop width", async ({
      page,
    }) => {
      await runSettingsFlow(page, "phone", "tap");
      await page.setViewportSize({ width: 1280, height: 800 });
      await runSettingsFlow(page, "desktop", "click");
    });
  });

  test.describe("desktop", () => {
    test.use({ viewport: { width: 1280, height: 800 } });

    test("the Spend page lists today and this week, drills into a project, opens a chat", async ({
      page,
    }) => {
      await runSpendPageFlow(page, "desktop", "click");
    });

    test("the chat menu shows its spend, pauses it after the turn, and resumes", async ({
      page,
    }) => {
      await runMenuAndPauseFlow(page, "desktop", "click");
    });
  });
});
