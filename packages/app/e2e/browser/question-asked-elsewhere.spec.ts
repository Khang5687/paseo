import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { expect, test, type Page } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// One question, one box (owner decision Q447): a question another chat has open makes no box in
// the second chat. Its words stay, with one gray "Asked in …" line that opens the first chat.

const QUESTION = [
  "❓ **Q654** - **Hands-free**: which key starts listening?",
  "",
  "➡️ the side button",
].join("\n");

const BORROWED_REPLY = ["One thing from the voice work.", "", QUESTION].join("\n");

async function seedBothChats() {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "asked-elsewhere-",
    title: "Voice manager",
    initialPrompt: "Plan hands-free.",
    featureValues: { mockAssistantResponses: [QUESTION] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  const second = await workspace.client.createAgent({
    provider: "mock",
    cwd: workspace.cwd,
    workspaceId: workspace.workspaceId,
    title: "Paseo manager",
    modeId: "load-test",
    model: "e2e-fast-stream",
    initialPrompt: "Anything open?",
    featureValues: { mockAssistantResponses: [BORROWED_REPLY] },
  });
  await workspace.client.waitForAgentUpsert(
    second.id,
    (snapshot) =>
      Boolean((snapshot as Pick<AgentSnapshotPayload, "elsewhereQuestions">).elsewhereQuestions),
    30_000,
  );
  return { workspace, secondId: second.id };
}

async function expectMarkThenOpenIt(page: Page, shot: string, tap: boolean) {
  const { workspace, secondId } = await seedBothChats();
  try {
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: secondId });
    const line = page.getByTestId("elsewhere-question-line");
    await expect(line).toHaveText("Asked in Voice manager", { timeout: 30_000 });
    // The words stay readable, and no box asks them here.
    await expect(page.getByText("which key starts listening?").first()).toBeVisible();
    // The first chat's tab may stay mounted behind this one with its own box, hence `visible`.
    const box = page.getByTestId("open-questions-pill").filter({ visible: true });
    await expect(box).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath(shot) });

    if (tap) await line.tap();
    else await line.click();
    await expect(box).toContainText("1 open question", { timeout: 30_000 });
    await expect(page.getByTestId("elsewhere-question-line").filter({ visible: true })).toHaveCount(
      0,
    );
  } finally {
    await workspace.cleanup();
  }
}

test.describe("desktop width", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("marks the line and opens the chat that has the question", async ({ page }) => {
    await expectMarkThenOpenIt(page, "asked-elsewhere-desktop.png", false);
  });
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("marks the line and opens the chat that has the question", async ({ page }) => {
    await expectMarkThenOpenIt(page, "asked-elsewhere-phone.png", true);
  });
});
