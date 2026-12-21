import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

// Control board: two chats end with ❓ questions. The board shows one chat at a time; the owner
// answers a card in each, one SEND sends each chat only its own answers, the fully answered chat
// leaves the board and the skipped card stays. Driven by taps.

function questionsReply(cards: { label: string; title: string; pick: string }[]): string {
  return [
    "Before I go on.",
    "",
    ...cards.flatMap((card, index) => [
      ...(index > 0 ? ["---", ""] : []),
      `❓ **${card.label}** - **${card.title}**: which one?`,
      "",
      `➡️ ${card.pick}`,
      "",
    ]),
  ].join("\n");
}

interface Seeded {
  alpha: MockAgentWorkspace;
  beta: MockAgentWorkspace;
}

async function seedTwoWaitingChats(prefix: string): Promise<Seeded> {
  const alpha = await seedMockAgentWorkspace({
    repoPrefix: `${prefix}alpha-`,
    title: "Alpha chat",
    initialPrompt: "Plan alpha.",
    featureValues: {
      mockAssistantResponses: [
        questionsReply([
          { label: "Q400", title: "Alpha colors", pick: "blue" },
          { label: "Q401", title: "Alpha fonts", pick: "serif" },
        ]),
        "Thanks.",
      ],
    },
  });
  const beta = await seedMockAgentWorkspace({
    repoPrefix: `${prefix}beta-`,
    title: "Beta chat",
    initialPrompt: "Plan beta.",
    featureValues: {
      mockAssistantResponses: [
        questionsReply([{ label: "Q500", title: "Beta layout", pick: "grid" }]),
        "Thanks.",
      ],
    },
  });
  await alpha.client.waitForFinish(alpha.agentId, 30_000);
  await beta.client.waitForFinish(beta.agentId, 30_000);
  return { alpha, beta };
}

function press(locator: Locator, tap: boolean): Promise<void> {
  return tap ? locator.tap() : locator.click();
}

/** Brings a chat into the big area: it is there already, or its Next up row focuses it. */
async function focusChat(page: Page, chat: MockAgentWorkspace, tap: boolean): Promise<Locator> {
  const big = page.getByTestId(`board-chat-${chat.workspaceId}`);
  const row = page.getByTestId(`board-next-${chat.workspaceId}`);
  await expect(big.or(row)).toBeVisible({ timeout: 30_000 });
  if (!(await big.isVisible())) await press(row, tap);
  await expect(big).toBeVisible();
  return big;
}

async function answerAndSend(page: Page, { alpha, beta }: Seeded, tap: boolean, shot: string) {
  await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });

  const alphaBig = await focusChat(page, alpha, tap);
  await expect(alphaBig.getByTestId("board-question-Q401")).toBeVisible();
  await press(alphaBig.getByTestId("board-question-Q400-pick"), tap);
  await expect(alphaBig.getByTestId("board-question-Q400-answered")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath(`${shot}-answered.png`) });

  const betaBig = await focusChat(page, beta, tap);
  await betaBig.getByTestId("board-question-Q500-text").fill("cards in a list");
  await press(betaBig.getByTestId("board-question-Q500-set"), tap);
  await expect(betaBig.getByTestId("board-question-Q500-answered")).toContainText(
    "cards in a list",
  );

  const send = page.getByTestId("board-send");
  await expect(send).toContainText("2 · 2 chats");
  await page.screenshot({ path: test.info().outputPath(`${shot}-ready.png`) });
  await press(send, tap);

  // Beta had one question and it was sent: the chat leaves the board. Alpha keeps its skipped card.
  await expect(page.getByTestId(`board-chat-${beta.workspaceId}`)).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.getByTestId(`board-next-${beta.workspaceId}`)).toHaveCount(0);
  const alphaAfter = await focusChat(page, alpha, tap);
  await expect(alphaAfter.getByTestId("board-question-Q401")).toBeVisible();
  await expect(alphaAfter.getByTestId("board-question-Q400")).toHaveCount(0);
  await expect(alphaAfter.getByTestId("board-question-Q400-answered")).toHaveCount(0);
  await expect(send).not.toContainText("·");
  await page.screenshot({ path: test.info().outputPath(`${shot}-after.png`) });
}

async function expectOwnAnswersOnly(page: Page, { alpha, beta }: Seeded) {
  await openAgentRoute(page, alpha);
  const alphaSent = page.getByTestId("user-message").filter({ hasText: "Q400" });
  await expect(alphaSent).toContainText("Q400 (Alpha colors) yes: blue", { timeout: 30_000 });
  await expect(alphaSent).not.toContainText("Q401");
  await expect(alphaSent).not.toContainText("Q500");

  await openAgentRoute(page, beta);
  const betaSent = page.getByTestId("user-message").filter({ hasText: "Q500" });
  await expect(betaSent).toContainText("Q500 (Beta layout) cards in a list", { timeout: 30_000 });
  await expect(betaSent).not.toContainText("Q400");
}

// A chat whose `Left to do` names one command for the owner (docs/owner-todos.md).
const TODO_REPLY = [
  "The demo page is ready.",
  "",
  "C1: prints a hello line",
  "```bash",
  "echo hello-from-board",
  "```",
  "",
  "Done: no, because one step is yours.",
  "",
  "Left to do:",
  "- **You:** run C1 (prints a hello line);",
  "- **You:** install the phone app by hand once;",
  "- **Me:** start the build.",
].join("\n");

/** A chat that waits on nothing, so the sidebar has a second project and its Board key. */
function seedIdleChat(prefix: string): Promise<MockAgentWorkspace> {
  return seedMockAgentWorkspace({
    repoPrefix: `${prefix}idle-`,
    title: "Idle chat",
    initialPrompt: "Hello.",
    featureValues: { mockAssistantResponses: ["Hi."] },
  });
}

async function openBoard(page: Page, from: MockAgentWorkspace): Promise<void> {
  await openAgentRoute(page, from);
  await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("sidebar-project-rail-board").click();
  await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
}

test.describe("iPad landscape", () => {
  test.use({ viewport: { width: 1180, height: 820 } });

  test("a to-do with a command runs from the board and ticks off", async ({ page }) => {
    const idle = await seedIdleChat("board-todo-");
    const chat = await seedMockAgentWorkspace({
      repoPrefix: "board-todo-chat-",
      title: "Demo page",
      initialPrompt: "Build the demo page.",
      featureValues: { mockAssistantResponses: [TODO_REPLY, "Noted.", "Noted."] },
    });
    try {
      await chat.client.waitForFinish(chat.agentId, 30_000);
      await openBoard(page, idle);
      const todos = page.getByTestId("board-todos");
      await expect(todos).toContainText("run C1 (prints a hello line)", { timeout: 30_000 });
      // The row with a command comes first and shows it.
      await expect(todos.locator('[data-testid^="board-todo-row-"]').first()).toContainText(
        "echo hello-from-board",
      );

      await todos.getByTestId(/^board-todo-run-.+-C1$/).click();
      const runView = page.getByTestId(/^board-todo-run-view-/);
      await expect(runView).toBeVisible();
      await runView.getByTestId("code-run-confirm").click();

      // Exit 0 ticks it off: the row goes and the big area returns to the board.
      await expect(todos).not.toContainText("run C1 (prints a hello line)", { timeout: 30_000 });
      await expect(runView).toHaveCount(0);
      await expect(todos).toContainText("install the phone app by hand once");
    } finally {
      await chat.cleanup();
      await idle.cleanup();
    }
  });

  test("a chat that starts to wait washes the board in the asking colour", async ({ page }) => {
    const idle = await seedIdleChat("board-ask-");
    const other = await seedIdleChat("board-ask-other-");
    await idle.client.waitForFinish(idle.agentId, 30_000);
    await other.client.waitForFinish(other.agentId, 30_000);
    let asking: MockAgentWorkspace | null = null;
    try {
      await openBoard(page, idle);
      await expect(page.getByTestId("board-wash")).toHaveCount(0);

      asking = await seedMockAgentWorkspace({
        repoPrefix: "board-ask-chat-",
        title: "Asking chat",
        initialPrompt: "Plan it.",
        featureValues: {
          mockAssistantResponses: [
            questionsReply([{ label: "Q600", title: "New ask", pick: "yes" }]),
          ],
        },
      });
      await expect(page.getByTestId("board-wash")).toBeVisible({ timeout: 30_000 });
      await expect(
        page.locator('[data-testid="board-count-need-you"][data-flashing="true"]'),
      ).toBeAttached();

      // A touch anywhere ends it at once.
      await page.getByTestId("board-big").click({ position: { x: 20, y: 20 } });
      await expect(page.getByTestId("board-wash")).toHaveCount(0);
    } finally {
      await asking?.cleanup();
      await other.cleanup();
      await idle.cleanup();
    }
  });

  test("the rail's Board key opens the board and one SEND answers two chats", async ({ page }) => {
    const seeded = await seedTwoWaitingChats("board-desktop-");
    try {
      await openAgentRoute(page, seeded.alpha);
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("sidebar-project-rail-board").click();
      await answerAndSend(page, seeded, false, "board-wide");
      await expectOwnAnswersOnly(page, seeded);
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the Board chip opens the board and one SEND answers two chats", async ({ page }) => {
    const seeded = await seedTwoWaitingChats("board-phone-");
    try {
      await openAgentRoute(page, seeded.alpha);
      // The menu button works once the chat has loaded; a tap during the spinner is lost.
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      const chip = page.getByTestId("sidebar-project-chip-board");
      await expect(chip).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("board-chip.png") });
      await chip.tap();
      await answerAndSend(page, seeded, true, "board-phone");
      await page.getByTestId("board-back").tap();
      await expect(page.getByTestId("board-screen")).toHaveCount(0);
      await expectOwnAnswersOnly(page, seeded);
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });
});
