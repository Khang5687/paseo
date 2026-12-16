import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { expect, test } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// Questions on hold (owner decision Q244): an agent's ⏸️ line parks its own open questions until
// it asks them again. Held questions leave the purple count and Needs you; the bar shows a gray
// "3 on hold · reason" pill, the chat a gray "on hold" line and a tag on each held ❓ question,
// and Needs you one gray line for the chat. Asking a question again brings it back.

const QUESTIONS_REPLY = [
  "Three things about the verses screen.",
  "",
  "❓ **Q742** - **How you land**: dim the feed or cut to the verse?",
  "",
  "➡️ dim the feed",
  "",
  "---",
  "",
  "❓ **Q743** - **The way back**: swipe down or a back button?",
  "",
  "➡️ swipe down",
  "",
  "---",
  "",
  "❓ **Q744** - **One Bible**: one translation or the picker?",
  "",
  "➡️ one translation",
].join("\n");

const HOLD_REPLY = [
  "OK, I'll build a demo page first so you can see them.",
  "",
  "⏸️ Q742 Q743 Q744: after the demo page",
].join("\n");

const REASK_REPLY = [
  "The demo page is ready.",
  "",
  "❓ **Q742** - **How you land**: dim the feed or cut to the verse? See the demo page.",
  "",
  "➡️ dim the feed",
].join("\n");

function heldCountOf(snapshot: unknown): number {
  const questions = (snapshot as Pick<AgentSnapshotPayload, "openQuestions">).openQuestions ?? [];
  return questions.filter((question) => question.hold).length;
}

// A second project, because the project strip (rail, chips, Needs you entry) shows from two up.
async function seedAndHold(prefix: string) {
  const idle = await seedMockAgentWorkspace({
    repoPrefix: `idle-${prefix}`,
    title: "Idle chat",
    initialPrompt: "Hello.",
    featureValues: { mockAssistantResponses: ["Hi."] },
  });
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Going to the verses",
    initialPrompt: "Plan the verses screen.",
    featureValues: { mockAssistantResponses: [QUESTIONS_REPLY, HOLD_REPLY, REASK_REPLY] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  const say = async (text: string, held: number) => {
    await workspace.client.sendAgentMessage(workspace.agentId, text);
    await workspace.client.waitForAgentUpsert(
      workspace.agentId,
      (snapshot) => heldCountOf(snapshot) === held,
      30_000,
    );
    await workspace.client.waitForFinish(workspace.agentId, 30_000);
  };
  const cleanup = async () => {
    await workspace.cleanup();
    await idle.cleanup();
  };
  return { workspace, say, cleanup };
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("held questions turn the pill gray, leave Needs you, and come back when asked again", async ({
    page,
  }) => {
    const { workspace, say, cleanup } = await seedAndHold("held-questions-phone-");
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("open-questions-pill");
      await expect(pill).toContainText("3 open questions", { timeout: 30_000 });

      await say("Make a demo page first.", 3);

      await expect(pill).toContainText("3 on hold · after the demo page", { timeout: 30_000 });
      await expect(page.getByTestId("held-question-line")).toHaveText(
        "Q742 · Q743 · Q744 on hold: after the demo page",
      );
      await expect(page.getByTestId("held-question-tag-Q742")).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("held-chat-phone.png") });

      await pill.tap();
      const panel = page.getByTestId("open-questions-panel");
      await expect(panel.getByTestId("held-questions-list")).toContainText("Q743 · The way back");
      await expect(panel.getByTestId("open-questions-send")).toHaveCount(0);
      await expect(panel.getByTestId("held-questions-list")).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath("held-panel-phone.png") });
      // The sheet covers the pill on the phone: close it from its backdrop, as a finger does.
      const backdrop = page.getByRole("button", { name: "Bottom sheet backdrop" }).first();
      const backdropBox = await backdrop.boundingBox();
      if (!backdropBox) throw new Error("The sheet has no backdrop");
      await page.touchscreen.tap(backdropBox.x + backdropBox.width / 2, backdropBox.y + 24);
      await expect(backdrop).toHaveCount(0, { timeout: 10_000 });

      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await expect(page.getByTestId("sidebar-needs-you-count")).toHaveCount(0);
      await page.getByTestId("sidebar-project-chip-needs-you").tap();
      await expect(page.getByTestId("needs-you-empty")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId(`needs-you-chat-${workspace.workspaceId}`)).toHaveCount(0);
      const heldLine = page.getByTestId(`needs-you-held-${workspace.workspaceId}`);
      // The phone drops the reason; the chat's own pill says it.
      await expect(heldLine).toHaveText(/^On hold: held-questions-phone-\S+ › .+ · 3$/);
      // The menu slides away after the tap; wait for it so the picture shows the page.
      await expect(page.getByTestId("sidebar-project-chip-needs-you")).not.toBeInViewport();
      await page.screenshot({ path: test.info().outputPath("held-needs-you-phone.png") });

      await heldLine.tap();
      await expect(pill).toContainText("3 on hold", { timeout: 30_000 });

      await say("The demo page is up.", 2);

      await expect(pill).toContainText("1 open question · Q742", { timeout: 30_000 });
      await pill.tap();
      await expect(page.getByTestId("open-question-Q742")).toBeVisible();
      await expect(page.getByTestId("held-questions-list")).toContainText("Q744 · One Bible");
      await expect(page.getByTestId("open-question-Q742")).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath("held-reasked-phone.png") });
    } finally {
      await cleanup();
    }
  });
});

test("desktop Needs you names the held chat with its reason and the rail counts nothing", async ({
  page,
}) => {
  const { workspace, say, cleanup } = await seedAndHold("held-questions-desktop-");
  try {
    await openAgentRoute(page, workspace);
    const count = page
      .getByTestId("sidebar-project-rail-needs-you")
      .getByTestId("sidebar-needs-you-count");
    await expect(count).toBeVisible({ timeout: 30_000 });

    await say("Make a demo page first.", 3);

    await expect(count).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("open-questions-pill")).toContainText(
      "3 on hold · after the demo page",
    );
    await page.getByTestId("sidebar-project-rail-needs-you").click();
    await expect(page.getByTestId(`needs-you-held-${workspace.workspaceId}`)).toHaveText(
      /^On hold: held-questions-desktop-\S+ › .+ · 3 · after the demo page$/,
      { timeout: 30_000 },
    );
    await page.screenshot({ path: test.info().outputPath("held-needs-you-desktop.png") });
  } finally {
    await cleanup();
  }
});
