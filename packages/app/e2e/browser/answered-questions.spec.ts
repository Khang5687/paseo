import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { expect, test } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// Answered lines (owner decision Q291): the owner answers in plain words that name no label, and
// the agent closes the questions with a ✅ line. They leave every questions surface at once (the
// pill, Needs you, the purple count) and the chat shows one gray "Q… answered" line without the
// agent's note.

const QUESTIONS_REPLY = [
  "Four things before I build.",
  "",
  "❓ **Q818** - **Strip icons**: round or square?",
  "",
  "➡️ round, like the avatars",
  "",
  "---",
  "",
  "❓ **Q819** - **Sidebar order**: newest first or oldest first?",
  "",
  "➡️ newest first",
  "",
  "---",
  "",
  "❓ **Q820** - **Port**: 6768 or 6769?",
  "",
  "➡️ 6769",
  "",
  "---",
  "",
  "❓ **Q821** - **Host**: Omen or the Mac?",
  "",
  "➡️ the Omen",
].join("\n");

const SOME_REPLY = [
  "Got it, round icons on 6769.",
  "",
  '✅ Q818 Q820: answered, you said "the round ones, and the new port"',
].join("\n");

const ALL_REPLY = [
  "Got it, building now.",
  "",
  '✅ Q819 Q821: answered, you said "newest first, the Omen"',
].join("\n");

function openIdsOf(snapshot: unknown): string[] {
  const questions = (snapshot as Pick<AgentSnapshotPayload, "openQuestions">).openQuestions ?? [];
  return questions.map((question) => question.id);
}

// A second project, because the project strip (rail, chips, Needs you entry) shows from two up.
async function seedAndAnswer(prefix: string, replies: string[]) {
  const idle = await seedMockAgentWorkspace({
    repoPrefix: `idle-${prefix}`,
    title: "Idle chat",
    initialPrompt: "Hello.",
    featureValues: { mockAssistantResponses: ["Hi."] },
  });
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Answered questions",
    initialPrompt: "Plan the sidebar.",
    featureValues: { mockAssistantResponses: [QUESTIONS_REPLY, ...replies] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  // The words name no Q label and are no blanket "yes": only the agent's ✅ closes anything.
  const say = async (text: string, openIds: string[]) => {
    await workspace.client.sendAgentMessage(workspace.agentId, text);
    await workspace.client.waitForAgentUpsert(
      workspace.agentId,
      (snapshot) => openIdsOf(snapshot).join(",") === openIds.join(","),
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

  test("a ✅ line closes the questions it names and shows one gray line", async ({ page }) => {
    const { workspace, say, cleanup } = await seedAndAnswer("answered-questions-phone-", [
      SOME_REPLY,
    ]);
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("open-questions-pill");
      await expect(pill).toContainText("4 open questions", { timeout: 30_000 });

      await say("The round ones, and the new port.", ["Q819", "Q821"]);

      await expect(pill).toContainText("2 open questions · Q819 · Q821", { timeout: 30_000 });
      const line = page.getByTestId("answered-question-Q818-Q820");
      await expect(line).toHaveText("Q818 · Q820 answered");
      // The agent's note stays out of the line.
      await expect(page.getByTestId("answered-questions")).not.toContainText("you said");
      await line.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath("answered-chat-phone.png") });

      await pill.tap();
      await expect(page.getByTestId("open-question-Q819")).toBeVisible();
      await expect(page.getByTestId("open-question-Q818")).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("answered-panel-phone.png") });
    } finally {
      await cleanup();
    }
  });
});

test("closing every question clears the pill, the peek and the Needs you count", async ({
  page,
}) => {
  const { workspace, say, cleanup } = await seedAndAnswer("answered-questions-desktop-", [
    SOME_REPLY,
    ALL_REPLY,
  ]);
  try {
    await openAgentRoute(page, workspace);
    await expect(page.getByTestId("open-questions-pill")).toContainText("4 open questions", {
      timeout: 30_000,
    });
    const count = page
      .getByTestId("sidebar-project-rail-needs-you")
      .getByTestId("sidebar-needs-you-count");
    await expect(count).toBeVisible({ timeout: 30_000 });

    await say("The round ones, and the new port.", ["Q819", "Q821"]);
    await say("Newest first, and the Omen.", []);

    await expect(page.getByTestId("open-questions-pill")).toHaveCount(0, { timeout: 30_000 });
    await expect(count).toHaveCount(0);
    await expect(page.getByTestId("answered-question-Q819-Q821")).toHaveText(
      "Q819 · Q821 answered",
    );
    await page.screenshot({ path: test.info().outputPath("answered-lines-desktop.png") });
  } finally {
    await cleanup();
  }
});
