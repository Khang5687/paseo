import { expect, test, type Page } from "../support/fixtures";
import {
  readScrollMetrics,
  scrollChatAwayFromBottom,
} from "../support/helpers/agent-bottom-anchor";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";

// Needs you: two chats in two projects end with ❓ questions. The page lists both, one Send sends
// each chat only its own answers, and the skipped card stays. Driven by taps.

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

async function seedTwoWaitingChats(prefix: string): Promise<Seeded> {
  const alpha = await seedMockAgentWorkspace({
    repoPrefix: `${prefix}alpha-`,
    title: "Alpha chat",
    initialPrompt: "Plan alpha.",
    featureValues: {
      mockAssistantResponses: [
        questionsReply([
          { label: "Q200", title: "Alpha colors", pick: "blue" },
          { label: "Q201", title: "Alpha fonts", pick: "serif" },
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
        questionsReply([{ label: "Q300", title: "Beta layout", pick: "grid" }]),
        "Thanks.",
      ],
    },
  });
  await alpha.client.waitForFinish(alpha.agentId, 30_000);
  await beta.client.waitForFinish(beta.agentId, 30_000);
  return { alpha, beta };
}

interface Seeded {
  alpha: MockAgentWorkspace;
  beta: MockAgentWorkspace;
}

function readClipboard(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

async function answerAndSend(page: Page, { alpha, beta }: Seeded, tap: boolean) {
  const alphaSection = page.getByTestId(`needs-you-chat-${alpha.workspaceId}`);
  const betaSection = page.getByTestId(`needs-you-chat-${beta.workspaceId}`);
  await expect(alphaSection).toBeVisible({ timeout: 30_000 });
  await expect(betaSection).toBeVisible();
  await expect(alphaSection.getByTestId("open-question-Q201")).toBeVisible();

  const pick = alphaSection.getByTestId("open-question-Q200-pick");
  await (tap ? pick.tap() : pick.click());
  await expect(alphaSection.getByTestId("open-question-Q200-answered")).toBeVisible();
  await betaSection.getByTestId("open-question-Q300-text").fill("cards in a list");
  await page.screenshot({ path: test.info().outputPath("needs-you.png") });

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const copy = page.getByTestId("needs-you-copy");
  await (tap ? copy.tap() : copy.click());
  await expect(copy).toHaveAccessibleName("Copied");
  await page.screenshot({ path: test.info().outputPath("needs-you-copied.png") });
  // Each chat's own lines under its heading ("project › chat"); the skipped card is not in it,
  // and nothing was sent.
  await expect
    .poll(() => readClipboard(page))
    .toMatch(
      /^[^\n]+ › [^\n]+\nQ200 \(Alpha colors\) go with the agent's pick "blue"\n\n[^\n]+ › [^\n]+\nQ300 /,
    );
  const copiedText = await readClipboard(page);
  expect(copiedText).toContain("Q300 (Beta layout) cards in a list");
  expect(copiedText).not.toContain("Q201");
  await expect(alphaSection.getByTestId("open-question-Q200-answered")).toBeVisible();

  const send = page.getByTestId("needs-you-send");
  await expect(send).toContainText("Send 2 answers");
  await (tap ? send.tap() : send.click());
  await expect(alphaSection.getByTestId("open-question-Q200-answered")).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(alphaSection.getByTestId("open-question-Q201")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("needs-you-after.png") });
}

async function expectOwnAnswersOnly(page: Page, { alpha, beta }: Seeded) {
  await openAgentRoute(page, alpha);
  const alphaSent = page.getByTestId("user-message").filter({ hasText: "Q200" });
  await expect(alphaSent).toContainText('Q200 (Alpha colors) go with the agent\'s pick "blue"', {
    timeout: 30_000,
  });
  await expect(alphaSent).not.toContainText("Q201");
  await expect(alphaSent).not.toContainText("Q300");

  await openAgentRoute(page, beta);
  const betaSent = page.getByTestId("user-message").filter({ hasText: "Q300" });
  await expect(betaSent).toContainText("Q300 (Beta layout) cards in a list", { timeout: 30_000 });
  await expect(betaSent).not.toContainText("Q200");
}

test("one Send answers two chats from the rail's Needs you", async ({ page }) => {
  const seeded = await seedTwoWaitingChats("needs-you-desktop-");
  try {
    await openAgentRoute(page, seeded.alpha);
    const rail = page.getByTestId("sidebar-project-rail-needs-you");
    await expect(rail.getByTestId("sidebar-needs-you-count")).toBeVisible({ timeout: 30_000 });
    await rail.click();
    await answerAndSend(page, seeded, false);
    await expectOwnAnswersOnly(page, seeded);
  } finally {
    await seeded.alpha.cleanup();
    await seeded.beta.cleanup();
  }
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the first chip opens Needs you and one Send answers both chats", async ({ page }) => {
    const seeded = await seedTwoWaitingChats("needs-you-phone-");
    try {
      await openAgentRoute(page, seeded.alpha);
      // The menu button works once the chat has loaded; a tap during the spinner is lost.
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      const chip = page.getByTestId("sidebar-project-chip-needs-you");
      await expect(chip).toBeVisible();
      await expect(chip.getByTestId("sidebar-needs-you-chip-count")).toBeVisible({
        timeout: 30_000,
      });
      await page.screenshot({ path: test.info().outputPath("needs-you-chip.png") });
      await chip.tap();
      await answerAndSend(page, seeded, true);
      await expectOwnAnswersOnly(page, seeded);
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });
});

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1180, height: 820 },
]) {
  test(`All picks fills in one chat's cards and sends nothing at ${width}x${height}`, async ({
    page,
  }) => {
    const { alpha, beta } = await seedTwoWaitingChats("needs-you-all-picks-");
    try {
      await page.setViewportSize({ width, height });
      await openAgentRoute(page, alpha);
      await page.goto("/needs-you");
      const alphaSection = page.getByTestId(`needs-you-chat-${alpha.workspaceId}`);
      const betaSection = page.getByTestId(`needs-you-chat-${beta.workspaceId}`);
      const allPicks = page.getByTestId(`needs-you-all-picks-${alpha.workspaceId}`);
      await expect(allPicks).toBeVisible({ timeout: 30_000 });
      // One question needs no second way to take its pick.
      await expect(betaSection.getByTestId("open-question-Q300")).toBeVisible();
      await expect(page.getByTestId(`needs-you-all-picks-${beta.workspaceId}`)).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("needs-you-all-picks-before.png") });

      await allPicks.click();
      await expect(alphaSection.getByTestId("open-question-Q200-answered")).toBeVisible();
      await expect(alphaSection.getByTestId("open-question-Q201-answered")).toBeVisible();
      await expect(allPicks).toBeDisabled();
      await expect(page.getByTestId("needs-you-send")).toContainText("Send 2 answers");
      await page.screenshot({ path: test.info().outputPath("needs-you-all-picks-after.png") });
    } finally {
      await alpha.cleanup();
      await beta.cleanup();
    }
  });
}

async function expectAtEndWithQuestion(page: Page) {
  await expect(page.getByText("Harbor colors").filter({ visible: true }).last()).toBeInViewport({
    timeout: 60_000,
  });
  await expect
    .poll(async () => (await readScrollMetrics(page)).distanceFromBottom)
    .toBeLessThanOrEqual(72);
}

async function readFurtherUp(page: Page, agentId: string) {
  await scrollChatAwayFromBottom(page, { deltaY: -1_500, minDistanceFromBottom: 600 });
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("chat-reading-places") ?? ""))
    .toContain(agentId);
}

test("a card and a notification open the chat at its question, not where he was reading", async ({
  page,
}) => {
  const story = Array.from({ length: 60 }, (_, index) => `Paragraph ${index} of the story.`);
  const chat = await seedMockAgentWorkspace({
    repoPrefix: "needs-you-latest-",
    title: "Harbor chat",
    initialPrompt: "Plan the harbor.",
    featureValues: {
      mockAssistantResponse: [
        ...story,
        questionsReply([{ label: "Q400", title: "Harbor colors", pick: "blue" }]),
      ].join("\n\n"),
    },
  });
  try {
    await chat.client.waitForFinish(chat.agentId, 30_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentRoute(page, chat);
    await readFurtherUp(page, chat.agentId);

    // The app starts again on Needs you, so the chat is drawn anew.
    await page.goto("/needs-you");
    await page.getByTestId(`needs-you-open-${chat.workspaceId}`).click();
    await expectAtEndWithQuestion(page);

    // The chat is on screen already when the notification is tapped.
    await readFurtherUp(page, chat.agentId);
    await page.evaluate(
      (data) =>
        window.dispatchEvent(new CustomEvent("paseo:web-notification-click", { detail: { data } })),
      { serverId: getServerId(), agentId: chat.agentId },
    );
    await expectAtEndWithQuestion(page);
  } finally {
    await chat.cleanup();
  }
});

test("the app starts on Needs you when he left it there, and a link still wins", async ({
  page,
}) => {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: "needs-you-reopen-",
    title: "Reopen chat",
    initialPrompt: "Plan the pier.",
    featureValues: {
      mockAssistantResponses: [
        questionsReply([{ label: "Q500", title: "Pier colors", pick: "blue" }]),
      ],
    },
  });
  const onChat = new RegExp(`/workspace/${chat.workspaceId}`);
  try {
    await chat.client.waitForFinish(chat.agentId, 30_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentRoute(page, chat);
    await page.goto("/needs-you");
    const card = page.getByTestId("open-question-Q500");
    await expect(card).toBeVisible({ timeout: 30_000 });

    // The app is shut and opened again: a start at the root.
    await page.goto("/");
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/needs-you$/);

    // Shut on Needs you once more, but opened from a link to the chat.
    await openAgentRoute(page, chat);
    await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });

    // Shut in the chat: the last chat, as before.
    await page.goto("/");
    await expect(page).toHaveURL(onChat, { timeout: 30_000 });
  } finally {
    await chat.cleanup();
  }
});
