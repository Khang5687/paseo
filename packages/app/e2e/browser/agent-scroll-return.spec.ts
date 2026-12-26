import { expect, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import {
  readScrollMetrics,
  scrollChatAwayFromBottom,
} from "../support/helpers/agent-bottom-anchor";
import { getServerId } from "../support/helpers/server-id";
import {
  openAgentChat,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import {
  continueToNextQuestion,
  fillQuestionAnswer,
  submitQuestionAnswers,
  waitForQuestionPrompt,
} from "../support/helpers/questions";
import { openMobileAgentSidebar } from "../support/helpers/sidebar";
import {
  expectTimelineBackAtPrompt,
  expectTimelinePromptVisible,
  seedLongMockAgentTimeline,
} from "../support/helpers/timeline-pagination";
import { switchWorkspaceViaSidebar } from "../support/helpers/workspace-ui";

async function expectChatAtBottom(page: Page, tolerancePx = 72): Promise<void> {
  await expect
    .poll(async () => (await readScrollMetrics(page)).distanceFromBottom, {
      timeout: 10_000,
    })
    .toBeLessThanOrEqual(tolerancePx);
}

async function openCompactWorkspace(
  page: Page,
  workspace: Pick<MockAgentWorkspace, "workspaceId">,
): Promise<void> {
  await openMobileAgentSidebar(page);
  await switchWorkspaceViaSidebar({
    page,
    serverId: getServerId(),
    workspaceId: workspace.workspaceId,
  });
}

function armDelayedScrollForHiddenChat(page: Page): Promise<void> {
  return page
    .locator('[data-testid="agent-chat-scroll"]:visible')
    .first()
    .evaluate((root) => {
      const scroll = root as HTMLElement;
      return new Promise<void>((resolve) => {
        const observer = new ResizeObserver(() => {
          if (scroll.getClientRects().length > 0) return;
          observer.disconnect();
          scroll.dispatchEvent(new Event("scroll"));
          resolve();
        });
        observer.observe(scroll);
      });
    });
}

test("pointer jitter cannot turn geometry changes into scroll intent", async ({ page }) => {
  test.setTimeout(240_000);
  const longChat = await seedLongMockAgentTimeline({ turns: 30 });
  const backgroundPrompt = "Continue after a pointer is released outside the chat";

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentChat(page, longChat);
    await expectTimelinePromptVisible(page, longChat.newestPrompt);
    await expectChatAtBottom(page);

    const scroll = page.locator('[data-testid="agent-chat-scroll"]:visible').first();
    const bounds = await scroll.boundingBox();
    expect(bounds, "Expected visible chat scroll bounds").not.toBeNull();
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2 - 3);
    await page.setViewportSize({ width: 390, height: 1124 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.mouse.move(410, bounds!.y + bounds!.height / 2 - 3);
    await page.mouse.up();

    await longChat.client.sendAgentMessage(longChat.agentId, backgroundPrompt);
    await longChat.client.waitForFinish(longChat.agentId, 20_000);
    await expectTimelinePromptVisible(page, backgroundPrompt);
    await expectChatAtBottom(page);
  } finally {
    await longChat.cleanup();
  }
});

test("a retained chat ignores delayed scroll delivery while hidden", async ({ page }) => {
  test.setTimeout(240_000);
  const longChat = await seedLongMockAgentTimeline({ turns: 30 });
  const otherWorkspace = await seedMockAgentWorkspace({
    repoPrefix: "scroll-return-hidden-other-",
    title: "Other workspace",
    initialPrompt: "Open the other workspace",
  });
  const backgroundPrompt = "emit 500 coalesced agent stream updates";

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentChat(page, longChat);
    await expectTimelinePromptVisible(page, longChat.newestPrompt);
    await expectChatAtBottom(page);

    const delayedScrollDelivered = armDelayedScrollForHiddenChat(page);
    await openCompactWorkspace(page, otherWorkspace);
    await delayedScrollDelivered;
    await longChat.client.sendAgentMessage(longChat.agentId, backgroundPrompt);
    await longChat.client.waitForFinish(longChat.agentId, 20_000);

    await openCompactWorkspace(page, longChat);
    await expectTimelinePromptVisible(page, backgroundPrompt);
    await expectChatAtBottom(page);
  } finally {
    await Promise.allSettled([longChat.cleanup(), otherWorkspace.cleanup()]);
  }
});

test("a retained streaming chat returns to the bottom and continues following", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const longChat = await seedLongMockAgentTimeline({ turns: 30 });
  const otherWorkspace = await seedMockAgentWorkspace({
    repoPrefix: "scroll-return-streaming-other-",
    title: "Other workspace",
    initialPrompt: "Open the other workspace",
  });
  const streamingPrompt = "Continue streaming while this workspace is hidden";

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentChat(page, longChat);
    await expectTimelinePromptVisible(page, longChat.newestPrompt);
    await expectChatAtBottom(page);

    await longChat.client.sendAgentMessage(longChat.agentId, streamingPrompt);
    await longChat.client.waitForAgentUpsert(
      longChat.agentId,
      (snapshot) => snapshot.status === "running",
      15_000,
    );
    await openCompactWorkspace(page, otherWorkspace);
    await openCompactWorkspace(page, longChat);

    await expectTimelinePromptVisible(page, streamingPrompt);
    await expectChatAtBottom(page);
    await longChat.client.waitForFinish(longChat.agentId, 20_000);
    await expectChatAtBottom(page);
  } finally {
    await Promise.allSettled([longChat.cleanup(), otherWorkspace.cleanup()]);
  }
});

test("a retained chat that was following output returns exactly to the bottom on desktop", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const followingChat = await seedLongMockAgentTimeline({ turns: 30 });
  // One turn shorter, so only the returning chat contains the newest prompt of the followed chat.
  const otherChat = await seedLongMockAgentTimeline({ turns: 29 });

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openAgentChat(page, followingChat);
    await expectTimelinePromptVisible(page, followingChat.newestPrompt);
    await expectChatAtBottom(page, 1);

    await switchWorkspaceViaSidebar({
      page,
      serverId: getServerId(),
      workspaceId: otherChat.workspaceId,
    });
    await expectTimelinePromptVisible(page, otherChat.newestPrompt);
    await expectChatAtBottom(page, 1);

    await switchWorkspaceViaSidebar({
      page,
      serverId: getServerId(),
      workspaceId: followingChat.workspaceId,
    });
    await expectTimelinePromptVisible(page, followingChat.newestPrompt);
    await expectChatAtBottom(page, 1);
  } finally {
    await Promise.allSettled([followingChat.cleanup(), otherChat.cleanup()]);
  }
});

test("a retained chat preserves an intentional reading position", async ({ page }) => {
  test.setTimeout(240_000);
  const longChat = await seedLongMockAgentTimeline({ turns: 30 });
  const otherWorkspace = await seedMockAgentWorkspace({
    repoPrefix: "scroll-return-reading-position-other-",
    title: "Other workspace",
    initialPrompt: "Open the other workspace",
  });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentChat(page, longChat);
    await expectTimelinePromptVisible(page, longChat.newestPrompt);
    const readingPosition = await scrollChatAwayFromBottom(page, {
      deltaY: -900,
      minDistanceFromBottom: 300,
    });

    await openCompactWorkspace(page, otherWorkspace);
    await openCompactWorkspace(page, longChat);

    await expect
      .poll(async () => Math.abs((await readScrollMetrics(page)).offsetY - readingPosition.offsetY))
      .toBeLessThanOrEqual(24);
  } finally {
    await Promise.allSettled([longChat.cleanup(), otherWorkspace.cleanup()]);
  }
});

test("the chat opens where he was reading after the app starts again", async ({ page }) => {
  test.setTimeout(240_000);
  const longChat = await seedLongMockAgentTimeline({ turns: 30 });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentChat(page, longChat);
    await expectTimelinePromptVisible(page, longChat.newestPrompt);
    await scrollChatAwayFromBottom(page, { deltaY: -1_500, minDistanceFromBottom: 600 });
    const timeline = page.locator('[data-testid="agent-chat-scroll"]:visible').first();
    const readPrompt = await timeline.evaluate((root) => {
      const top = root.getBoundingClientRect().top;
      const messages = [...root.querySelectorAll('[data-testid="user-message"]')];
      return messages.find((message) => message.getBoundingClientRect().top >= top)?.textContent;
    });
    expect(readPrompt).toBeTruthy();
    // The place is kept a moment after the scroll rests.
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("chat-reading-places") ?? ""))
      .toContain(longChat.agentId);

    await page.reload();

    await expect(
      timeline.getByTestId("user-message").filter({ hasText: readPrompt! }),
    ).toBeInViewport({ timeout: 60_000 });
    await expect
      .poll(async () => (await readScrollMetrics(page)).distanceFromBottom)
      .toBeGreaterThan(300);
  } finally {
    await longChat.cleanup();
  }
});

const LONG_TEXT =
  "This part explains one step of the plan in plain words, with a file and a reason. ";
/** Answers get their height late: Markdown and math load, a code block is measured. */
const LATE_PARTS = [
  LONG_TEXT.repeat(18),
  "$$\\int_0^1 \\frac{x^2 + 1}{\\sqrt{x}}\\,dx = \\sum_{k=0}^{n} \\binom{n}{k}$$",
  `\`\`\`ts\n${"export const value = compute(1, 2, 3);\n".repeat(12)}\`\`\``,
];

async function seedLongAnswers(): Promise<MockAgentWorkspace> {
  const answers = Array.from(
    { length: 14 },
    (_, index) =>
      `Answer ${index + 1}.\n\n${LONG_TEXT.repeat(6)}\n\n${LATE_PARTS[index % LATE_PARTS.length]}`,
  );
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "scroll-return-long-answers-",
    title: "Long answers",
    initialPrompt: "Question 1",
    featureValues: { mockAssistantResponses: answers },
  });
  await agent.client.waitForFinish(agent.agentId, 30_000);
  for (let index = 2; index <= answers.length; index += 1) {
    await agent.client.sendAgentMessage(agent.agentId, `Question ${index}`);
    await agent.client.waitForFinish(agent.agentId, 30_000);
  }
  return agent;
}

/** The message at the top of the screen, and the one the device keeps as his place. */
function readPlace(page: Page, agentId: string) {
  return page.evaluate((id) => {
    const scroll = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="agent-chat-scroll"]'),
    ].find((element) => element.getClientRects().length > 0);
    if (!scroll) return null;
    const top = scroll.getBoundingClientRect().top;
    const row = [...scroll.querySelectorAll<HTMLElement>("[data-message-id]")]
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.height > 0 && box.bottom - top > 12)
      .sort((a, b) => a.box.top - b.box.top)[0];
    const kept = JSON.parse(localStorage.getItem("chat-reading-places") ?? "{}");
    const places: Record<string, { seq: number }> = kept.state?.places ?? {};
    const entry = Object.entries(places).find(([key]) => key.includes(id));
    return { messageId: row?.element.dataset.messageId, seq: entry?.[1].seq };
  }, agentId);
}

async function expectPlace(
  page: Page,
  agentId: string,
  place: Awaited<ReturnType<typeof readPlace>>,
): Promise<void> {
  await expect.poll(() => readPlace(page, agentId), { timeout: 60_000 }).toEqual(place);
  // Rows that grow after the chat opened must not move him, and a wrong place must not be kept.
  await page.waitForTimeout(2_500);
  expect(await readPlace(page, agentId)).toEqual(place);
}

async function scrollToSomePlace(page: Page, agentId: string, deltaY: number) {
  await scrollChatAwayFromBottom(page, { deltaY, minDistanceFromBottom: 300 });
  await page.waitForTimeout(1_500);
  const place = await readPlace(page, agentId);
  expect(place?.messageId).toBeTruthy();
  expect(place?.seq).toBeGreaterThan(0);
  return place;
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`opened again and again at ${viewport.width} wide, he is where he was`, async ({ page }) => {
    test.setTimeout(300_000);
    const agent = await seedLongAnswers();

    try {
      await page.setViewportSize(viewport);
      await openAgentChat(page, agent);
      await expect(page.getByText("Answer 14.").first()).toBeVisible({ timeout: 30_000 });
      await expectChatAtBottom(page);

      for (const deltaY of [-700, -1_300, -1_600]) {
        const place = await scrollToSomePlace(page, agent.agentId, deltaY);
        for (let reload = 0; reload < 2; reload += 1) {
          await page.reload();
          await expectPlace(page, agent.agentId, place);
        }
      }
    } finally {
      await agent.cleanup();
    }
  });
}

test("half the window and back keeps the place", async ({ page }) => {
  test.setTimeout(240_000);
  const agent = await seedLongAnswers();

  try {
    await page.setViewportSize({ width: 1024, height: 844 });
    await openAgentChat(page, agent);
    await expect(page.getByText("Answer 14.").first()).toBeVisible({ timeout: 30_000 });
    await expectChatAtBottom(page);
    const place = await scrollToSomePlace(page, agent.agentId, -2_000);

    for (const width of [507, 1024, 507, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      await expectPlace(page, agent.agentId, place);
    }
  } finally {
    await agent.cleanup();
  }
});

test("the chat opens where he was reading when the device does not have that place", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const longChat = await seedLongMockAgentTimeline({ turns: 30 });

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentChat(page, longChat);
    await expectTimelinePromptVisible(page, longChat.newestPrompt);
    await scrollChatAwayFromBottom(page, { deltaY: -1_500, minDistanceFromBottom: 600 });
    const readPlaces = () => page.evaluate(() => localStorage.getItem("chat-reading-places") ?? "");
    await expect.poll(readPlaces).toContain(longChat.agentId);
    // A jump would leave its page on the device, so the place is written by hand: his message 5.
    const places = (await readPlaces()).replace(/"seq":\d+/, '"seq":9');
    await page.evaluate((value) => localStorage.setItem("chat-reading-places", value), places);

    await page.reload();

    await expectTimelineBackAtPrompt(page, longChat.prompts[4]);
  } finally {
    await longChat.cleanup();
  }
});

test("editing keys in an embedded question keep output following", async ({ page }) => {
  test.setTimeout(240_000);
  const longChat = await seedLongMockAgentTimeline({ turns: 30 });
  const questionPrompt = "Emit synthetic questions: two free-write questions.";
  const firstQuestion = "What is the GitHub private repo URL to push to?";
  const secondQuestion = "What should the first commit message be?";

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await openAgentChat(page, longChat);
    await expectTimelinePromptVisible(page, longChat.newestPrompt);
    await expectChatAtBottom(page);

    await longChat.client.sendAgentMessage(longChat.agentId, questionPrompt);
    await waitForQuestionPrompt(page, 30_000);
    await fillQuestionAnswer(page, {
      question: firstQuestion,
      answer: "git@github.com:user/private-repo.git",
    });
    const firstInput = page
      .getByTestId("question-form-card")
      .first()
      .getByRole("textbox", { name: firstQuestion });
    const inputBounds = await firstInput.boundingBox();
    expect(inputBounds, "Expected embedded question input bounds").not.toBeNull();
    await page.mouse.move(
      inputBounds!.x + inputBounds!.width / 2,
      inputBounds!.y + inputBounds!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      inputBounds!.x + inputBounds!.width / 2 + 20,
      inputBounds!.y + inputBounds!.height / 2 - 3,
    );
    await page.mouse.up();
    await firstInput.press("Home");
    await firstInput.press("ArrowUp");
    await continueToNextQuestion(page);
    await fillQuestionAnswer(page, {
      question: secondQuestion,
      answer: "Initialize private repo",
    });
    await submitQuestionAnswers(page);
    await longChat.client.waitForFinish(longChat.agentId, 20_000);

    await expectChatAtBottom(page);
  } finally {
    await longChat.cleanup();
  }
});
