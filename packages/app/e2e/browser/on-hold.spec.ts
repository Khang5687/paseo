import { parentAddressLabels } from "@getpaseo/protocol/agent-labels";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

// On hold (owner decisions Q451, Q452; docs/pause.md): a main agent's Pause reads "On hold". Its
// subagents stop with it, its open question leaves the needs-you count but stays in the chat, and
// Resume brings both back.

const ASKING_REPLY = [
  "The plan is ready.",
  "",
  "❓ **Q1** - **Storage**: SQLite or Postgres?",
  "",
  "➡️ SQLite",
].join("\n");

async function shot(page: Page, name: string): Promise<void> {
  const path = test.info().outputPath(name);
  // A menu fades in and the phone sidebar slides; the picture waits for it to settle.
  await page.waitForTimeout(500);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/** A main agent with an open question and one subagent, beside a second project: the project strip,
 * which holds the needs-you count, shows from two projects up. */
async function seedMainAgent(prefix: string) {
  const idle = await seedWorkspace({ repoPrefix: `idle-${prefix}`, title: "Idle work" });
  const work = await seedWorkspace({ repoPrefix: prefix, title: "Ship the storage" });
  const cleanup = async () => {
    await work.cleanup();
    await idle.cleanup();
  };
  try {
    const chat = {
      provider: "mock",
      cwd: work.repoPath,
      workspaceId: work.workspaceId,
      modeId: "load-test",
      model: "e2e-fast-stream",
    };
    const main = await work.client.createAgent({
      ...chat,
      title: "Storage manager",
      initialPrompt: "Plan the storage.",
      labels: { role: "main" },
      featureValues: { mockAssistantResponses: [ASKING_REPLY] },
    });
    await work.client.waitForFinish(main.id, 30_000);
    const subagent = await work.client.createAgent({
      ...chat,
      title: "Storage builder",
      initialPrompt: "Build the storage.",
      labels: {
        role: "helper",
        ...parentAddressLabels({ serverId: getServerId(), agentId: main.id }),
      },
      featureValues: { mockAssistantResponses: ["Built."] },
    });
    await work.client.waitForFinish(subagent.id, 30_000);
    const pausedBy = async (agentId: string) => {
      const found = await work.client.fetchAgent({ agentId });
      return (found?.agent as Pick<AgentSnapshotPayload, "pausedBy"> | undefined)?.pausedBy;
    };
    return { work, mainId: main.id, subagentId: subagent.id, pausedBy, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function runHoldFlow(
  page: Page,
  input: { width: "phone" | "desktop"; press: "tap" | "click"; theme: "light" | "dark" },
): Promise<void> {
  const { width, press, theme } = input;
  const name = `${width}-${theme}`;
  const { work, mainId, subagentId, pausedBy, cleanup } = await seedMainAgent(`on-hold-${name}-`);
  try {
    await page.addInitScript((value) => {
      localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: value }));
    }, theme);
    const openChat = () => openAgentRoute(page, { workspaceId: work.workspaceId, agentId: mainId });
    const openSidebar = async () => {
      if (width === "phone") {
        await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      }
    };
    const questions = page.getByTestId("open-questions-pill");
    // The subagent's pill shares the phone's row, so the words are short there.
    const asked = width === "phone" ? "1 question" : "1 open question";
    const count = page.getByTestId(
      width === "phone" ? "sidebar-needs-you-chip-count" : "sidebar-needs-you-count",
    );
    const rowNote = page
      .getByTestId(`sidebar-workspace-row-${getServerId()}:${work.workspaceId}`)
      .getByTestId("sidebar-workspace-paused");
    const menu = page.getByTestId("workspace-header-menu-trigger").first();

    await openChat();
    await expect(questions).toContainText(asked, { timeout: 30_000 });
    await openSidebar();
    await expect(count).toHaveText("1", { timeout: 30_000 });
    await shot(page, `on-hold-before-${name}.png`);

    if (width === "phone") await openChat();
    await menu[press]();
    const hold = page.getByTestId("workspace-header-pause-chat");
    await expect(hold).toHaveText("On hold", { timeout: 30_000 });
    await shot(page, `on-hold-menu-${name}.png`);
    await hold[press]();
    await expect(page.getByText("On hold after this turn", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect.poll(() => pausedBy(mainId), { timeout: 15_000 }).toBe(mainId);
    await expect.poll(() => pausedBy(subagentId), { timeout: 15_000 }).toBe(mainId);
    // Quiet everywhere else, still readable here.
    await expect(questions).toContainText(asked);
    await shot(page, `on-hold-chat-${name}.png`);

    await openSidebar();
    await expect(rowNote).toHaveText("On hold", { timeout: 30_000 });
    await expect(count).toHaveCount(0, { timeout: 30_000 });
    await shot(page, `on-hold-row-${name}.png`);

    if (width === "phone") await openChat();
    await menu[press]();
    await page.getByTestId("workspace-header-resume-chat")[press]();
    await expect(page.getByText("Resumed")).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => pausedBy(subagentId), { timeout: 15_000 }).toBeUndefined();

    await openSidebar();
    await expect(rowNote).toHaveCount(0, { timeout: 30_000 });
    await expect(count).toHaveText("1", { timeout: 30_000 });
  } finally {
    await cleanup();
  }
}

test.describe("On hold", () => {
  test.describe.configure({ timeout: 180_000 });

  test.describe("phone width", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    for (const theme of ["light", "dark"] as const) {
      test(`a main agent goes on hold and wakes by tapping, ${theme}`, async ({ page }) => {
        await runHoldFlow(page, { width: "phone", press: "tap", theme });
      });
    }
  });

  test.describe("desktop", () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    for (const theme of ["light", "dark"] as const) {
      test(`a main agent goes on hold and wakes from its menu, ${theme}`, async ({ page }) => {
        await runHoldFlow(page, { width: "desktop", press: "click", theme });
      });
    }
  });
});
