import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { expect, test, type Page } from "../support/fixtures";
import { primeAdditionalPage } from "../support/helpers/archive-tab";
import { composerLocator, expectComposerText } from "../support/helpers/composer";
import {
  cancelQueuedMessage,
  expectDeliveredOnce,
  expectQueued,
  expectQueueEmpty,
  openQueue,
  sendQueuedMessageNow,
} from "../support/helpers/composer-queue";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { waitForSettledRow } from "../support/helpers/sheet-layout";

// The questions bar: an agent's ❓ questions become cards above the composer, one Send answers the
// answered ones in one message, and a half answer shows on a second device. Driven by taps.

const QUESTIONS_REPLY = [
  "Three things before I build.",
  "",
  "❓ **Q100** - **Strip icons**: round or square?",
  "",
  "➡️ square icons with the project letter",
  "",
  "---",
  "",
  "❓ **Q101** - **Needs you icon**: where does it go?",
  "",
  "➡️ top of the rail, above All",
  "",
  "---",
  "",
  "❓ **Q104** - **Sidebar order**: what do I build first?",
  "",
  "➡️ the project strip first",
].join("\n");

// What Send would send for Q100 (picked) and Q104 (typed), which Copy answers must match.
const EXPECTED_COPY = [
  'Q100 (Strip icons) go with the agent\'s pick "square icons with the project letter"',
  "Q104 (Sidebar order) round chips first",
].join("\n");

function hostAnswer(snapshot: unknown, questionId: string) {
  const asked = (snapshot as Pick<AgentSnapshotPayload, "openQuestions">).openQuestions;
  return asked?.find((question) => question.id === questionId)?.answer;
}

function openLabels(snapshot: unknown) {
  const asked = (snapshot as Pick<AgentSnapshotPayload, "openQuestions">).openQuestions;
  return asked?.map((question) => question.id).join();
}

function readClipboard(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

async function seedQuestions(prefix: string) {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Questions bar",
    initialPrompt: "Plan the sidebar.",
    featureValues: { mockAssistantResponses: [QUESTIONS_REPLY, "Thanks, building now."] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  return workspace;
}

/**
 * On a phone the questions slide up in a sheet. A tap before the sheet rests is aimed at a button
 * that moves on, and Playwright scrolls the list by itself when it tries such a tap again.
 */
async function tapQuestionsPill(page: Page) {
  await page.getByTestId("open-questions-pill").tap();
  await waitForSettledRow(page.getByTestId("open-questions-send"));
}

/** The chat above the sheet closes it. */
async function closeQuestionsSheet(page: Page) {
  await page.touchscreen.tap(180, 24);
  await expect(page.getByTestId("open-questions-panel")).toHaveCount(0);
}

async function openQuestions(page: Page) {
  const pill = page.getByTestId("open-questions-pill");
  await expect(pill).toContainText("3 open questions", { timeout: 30_000 });
  await pill.click();
  await expect(page.getByTestId("open-question-Q100")).toBeVisible();
}

const MANY = 8;
const MANY_QUESTIONS_REPLY = Array.from({ length: MANY }, (_, index) =>
  [
    `❓ **Q${200 + index}** - **Part ${index + 1}**: ${"which way do we go here, and why? ".repeat(index + 1)}`,
    "",
    "➡️ the first way, because it is the smaller change",
  ].join("\n"),
).join("\n\n---\n\n");

// Short windows stand in for what the keyboard leaves, which a test browser does not have.
for (const { width, height, touch } of [
  { width: 390, height: 844, touch: true },
  { width: 390, height: 500, touch: true },
  { width: 820, height: 1180, touch: true },
  { width: 1440, height: 900, touch: false },
]) {
  test.describe(`the row with Send at ${width}x${height}`, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch });

    test("stays whole on the screen however far he scrolls the questions", async ({ page }) => {
      const workspace = await seedMockAgentWorkspace({
        repoPrefix: "open-questions-row-",
        title: "Questions row",
        initialPrompt: "Plan it all.",
        featureValues: { mockAssistantResponses: [MANY_QUESTIONS_REPLY] },
      });
      try {
        await workspace.client.waitForFinish(workspace.agentId, 30_000);
        await openAgentRoute(page, workspace);
        const pill = page.getByTestId("open-questions-pill");
        await expect(pill).toContainText(`${MANY} open questions`, { timeout: 30_000 });
        await pill.click();
        const send = page.getByTestId("open-questions-send");
        const summary = page.getByTestId("open-questions-summary");
        await waitForSettledRow(send);
        await waitForSettledRow(summary);

        // The last card scrolls all the way out from under the row.
        const last = page.getByTestId(`open-question-Q${199 + MANY}-pick`);
        await last.scrollIntoViewIfNeeded();
        await last.click();
        await expect(summary).toHaveText(`1 of ${MANY} answered · ${MANY - 1} stay open`);
        await waitForSettledRow(send);
        await send.click({ trial: true });
        await page.screenshot({ path: test.info().outputPath("send-row.png") });
      } finally {
        await workspace.cleanup();
      }
    });
  });
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("sends the answered cards in one message and keeps the skipped one open", async ({
    page,
  }) => {
    const workspace = await seedQuestions("open-questions-phone-");
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("open-questions-pill");
      await expect(pill).toContainText("3 open questions", { timeout: 30_000 });
      await tapQuestionsPill(page);

      await page.getByTestId("open-question-Q100-pick").tap();
      await expect(page.getByTestId("open-question-Q100-answered")).toBeVisible();
      await page.getByTestId("open-question-Q104-text").fill("round chips first");
      await expect(page.getByTestId("open-questions-summary")).toHaveText(
        "2 of 3 answered · 1 stay open",
      );
      await page.screenshot({ path: test.info().outputPath("questions-bar-phone.png") });
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      const copy = page.getByTestId("open-questions-copy");
      await copy.tap();
      await expect(copy).toHaveAccessibleName("Copied");
      await page.screenshot({ path: test.info().outputPath("questions-copy-phone.png") });
      await expect.poll(() => readClipboard(page)).toBe(EXPECTED_COPY);

      await page.getByTestId("open-questions-send").tap();
      const sent = page.getByTestId("user-message").filter({ hasText: "Q100 (Strip icons)" });
      await expect(sent).toContainText(
        'Q100 (Strip icons) go with the agent\'s pick "square icons with the project letter"',
      );
      await expect(sent).toContainText("Q104 (Sidebar order) round chips first");
      await expect(sent).not.toContainText("Q101");

      await workspace.client.waitForFinish(workspace.agentId, 30_000);
      await expect(page.getByTestId("open-questions-pill")).toContainText("1 open question", {
        timeout: 30_000,
      });
      await page.screenshot({ path: test.info().outputPath("questions-bar-phone-after.png") });
    } finally {
      await workspace.cleanup();
    }
  });
});

const ONE_QUESTION_REPLY = QUESTIONS_REPLY.split("\n---\n")[0];

interface TextSizes {
  uiBaseFontSize: number;
  contentFontSize: number;
}

function setTextSizes(page: Page, sizes: TextSizes): Promise<void> {
  return page.addInitScript((wanted) => {
    const key = "@paseo:app-settings";
    const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...settings, ...wanted }));
  }, sizes);
}

/** The card stands right under the list's top edge. */
async function expectCardAtTop(page: Page, questionId: string) {
  const list = page.getByTestId("open-questions-panel-scroll");
  const card = page.getByTestId(`open-question-${questionId}`);
  await expect
    .poll(async () => {
      const [listBox, cardBox] = await Promise.all([list.boundingBox(), card.boundingBox()]);
      return listBox && cardBox ? Math.round(cardBox.y - listBox.y) : null;
    })
    .toBe(8);
}

/** How high the button is to a finger: with the room around it that takes a press too. */
function pressHeight(button: Element): number {
  const boxes = [button, ...button.children].map((part) => part.getBoundingClientRect());
  const bottom = Math.max(...boxes.map((box) => box.bottom));
  return bottom - Math.min(...boxes.map((box) => box.top));
}

// The app's sizes on a phone, and big ones (docs/qa.md).
for (const sizes of [
  { uiBaseFontSize: 15, contentFontSize: 16 },
  { uiBaseFontSize: 18, contentFontSize: 18 },
]) {
  test.describe(`phone width, three helps, text size ${sizes.uiBaseFontSize}`, () => {
    test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

    test("a tap on a question opens its card, and the count goes on to the next open one", async ({
      page,
    }) => {
      await setTextSizes(page, sizes);
      const workspace = await seedMockAgentWorkspace({
        repoPrefix: "open-questions-tapped-",
        title: "Questions tapped",
        initialPrompt: "Plan it all.",
        featureValues: { mockAssistantResponses: [MANY_QUESTIONS_REPLY] },
      });
      try {
        await workspace.client.waitForFinish(workspace.agentId, 30_000);
        await openAgentRoute(page, workspace);
        await expect(page.getByTestId("open-questions-pill")).toBeVisible({ timeout: 30_000 });

        await page.getByTestId("assistant-message").getByText("Part 4", { exact: true }).tap();
        await waitForSettledRow(page.getByTestId("open-questions-send"));
        await expectCardAtTop(page, "Q203");
        await page.screenshot({ path: test.info().outputPath("chat-to-card.png") });

        await page.getByTestId("open-question-Q204-pick").tap();
        const next = page.getByTestId("open-questions-next-open");
        await expect(next).toHaveText(`${MANY - 1} stay open`);
        expect(await next.evaluate(pressHeight)).toBeGreaterThanOrEqual(44);
        await next.tap();
        await expectCardAtTop(page, "Q205");
        await page.screenshot({ path: test.info().outputPath("next-open.png") });
      } finally {
        await workspace.cleanup();
      }
    });

    test("one open question takes one tap, and its words in the chat do nothing after", async ({
      page,
    }) => {
      await setTextSizes(page, sizes);
      const workspace = await seedMockAgentWorkspace({
        repoPrefix: "open-questions-one-",
        title: "One question",
        initialPrompt: "Plan the sidebar.",
        featureValues: { mockAssistantResponses: [ONE_QUESTION_REPLY, "Thanks, building now."] },
      });
      try {
        await workspace.client.waitForFinish(workspace.agentId, 30_000);
        await openAgentRoute(page, workspace);
        await expect(page.getByTestId("open-questions-pill")).toBeVisible({ timeout: 30_000 });
        await tapQuestionsPill(page);
        const send = page.getByTestId("open-questions-send");
        await expect(send).toHaveText("Send the pick");
        await page.screenshot({ path: test.info().outputPath("one-question.png") });
        await send.tap();
        await expect(
          page.getByTestId("user-message").filter({ hasText: "Q100 (Strip icons)" }),
        ).toContainText('go with the agent\'s pick "square icons with the project letter"');
        await expect(page.getByTestId("open-questions-pill")).toHaveCount(0, { timeout: 30_000 });

        await page.getByTestId("assistant-message").getByText("Strip icons", { exact: true }).tap();
        // Longer than a tap waits for a second one.
        await page.waitForTimeout(500);
        await expect(page.getByTestId("open-questions-panel")).toHaveCount(0);
      } finally {
        await workspace.cleanup();
      }
    });
  });
}

test.describe("phone width, All picks", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("takes every pick at one tap, keeps the words he typed, and sends nothing", async ({
    page,
  }) => {
    const workspace = await seedQuestions("open-questions-all-picks-");
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("open-questions-pill");
      await expect(pill).toContainText("3 open questions", { timeout: 30_000 });
      await tapQuestionsPill(page);

      const words = page.getByTestId("open-question-Q104-text");
      await words.fill("round chips first");
      const allPicks = page.getByTestId("open-questions-all-picks");
      await page.screenshot({ path: test.info().outputPath("all-picks-before.png") });
      await allPicks.tap();
      await expect(page.getByTestId("open-question-Q100-answered")).toBeVisible();
      await expect(page.getByTestId("open-question-Q101-answered")).toBeVisible();
      await expect(words).toHaveValue("round chips first");
      await expect(page.getByTestId("open-questions-summary")).toHaveText(
        "3 of 3 answered · 0 stay open",
      );
      await expect(allPicks).toBeDisabled();
      await page.screenshot({ path: test.info().outputPath("all-picks-after.png") });
      await expect(page.getByTestId("user-message").filter({ hasText: "Q100" })).toHaveCount(0);

      await page.getByTestId("open-questions-send").tap();
      const sent = page.getByTestId("user-message").filter({ hasText: "Q100 (Strip icons)" });
      await expect(sent).toContainText("Q101 (Needs you icon) go with the agent's pick \"top of");
      await expect(sent).toContainText("Q104 (Sidebar order) round chips first");
    } finally {
      await workspace.cleanup();
    }
  });
});

test.describe("phone width, more room for an answer", () => {
  test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

  test("a pick with his words goes to the message box, takes a line under it, and is sent once", async ({
    page,
  }) => {
    const workspace = await seedQuestions("open-questions-to-box-");
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("open-questions-pill");
      await expect(pill).toContainText("3 open questions", { timeout: 30_000 });
      await tapQuestionsPill(page);

      await page.getByTestId("open-question-Q100-pick").tap();
      await page.getByTestId("open-question-Q100-add-words").tap();
      const words = page.getByTestId("open-question-Q100-text");
      await expect(words).toBeFocused();
      await words.fill("bigger on the phone");
      await words.press("Enter");
      await expect(page.getByTestId("open-question-Q100-answered")).toContainText(
        "You added: bigger on the phone",
      );
      await page.screenshot({ path: test.info().outputPath("pick-and-words.png") });

      await page.getByTestId("open-questions-to-box").tap();
      const box = composerLocator(page);
      const line =
        'Q100 (Strip icons) go with the agent\'s pick "square icons with the project letter", and in my own words: bigger on the phone';
      await expectComposerText(page, `${line}\n\n`);
      await expect(box).toBeFocused();
      await expect(pill).toContainText("2 open questions");
      await page.screenshot({ path: test.info().outputPath("in-message-box.png") });

      await tapQuestionsPill(page);
      await expect(page.getByTestId("open-question-Q100-in-box")).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("moved-card.png") });
      await page.getByTestId("open-question-Q100-show-box").tap();
      await expect(box).toBeFocused();
      await page.keyboard.type("Why is the strip slow?");
      await page.getByRole("button", { name: "Send message" }).tap();

      const sent = page.getByTestId("user-message").filter({ hasText: "Q100 (Strip icons)" });
      await expect(sent).toHaveCount(1);
      await expect(sent).toContainText("in my own words: bigger on the phone");
      await expect(sent).toContainText("Why is the strip slow?");
      await workspace.client.waitForAgentUpsert(
        workspace.agentId,
        (snapshot) => openLabels(snapshot) === "Q101,Q104",
        30_000,
      );
      await expect(pill).toContainText("2 open questions");
    } finally {
      await workspace.cleanup();
    }
  });
});

test.describe("phone width, while the agent works", () => {
  test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

  test("a tap on Send queues the answers and a hold sends them now, as his Send setting says", async ({
    page,
  }) => {
    const workspace = await seedMockAgentWorkspace({
      repoPrefix: "open-questions-queue-",
      title: "Questions bar",
      initialPrompt: "Plan the sidebar.",
      model: "one-minute-stream",
      featureValues: { mockAssistantResponses: [QUESTIONS_REPLY] },
    });
    try {
      await workspace.client.waitForFinish(workspace.agentId, 30_000);
      await workspace.client.sendAgentMessage(workspace.agentId, "Now draw the rail itself.");
      await page.addInitScript(() =>
        localStorage.setItem(
          "@paseo:app-settings",
          JSON.stringify({ sendBehavior: "queue", alternateSendBehavior: "steer" }),
        ),
      );
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("open-questions-pill");
      await expect(pill).toContainText("3 open questions", { timeout: 30_000 });
      const send = page.getByTestId("open-questions-send");

      await tapQuestionsPill(page);
      await page.getByTestId("open-question-Q100-pick").tap();
      await expect(send).toHaveAccessibleName("Send 1 answer. Queue message");
      await send.tap();
      await expect(page.getByTestId("open-question-Q100")).toHaveCount(0);
      await expect(page.getByTestId("open-question-Q101")).toBeVisible();
      await closeQuestionsSheet(page);
      // Beside the queue the pill is short, its name is not.
      await expect(pill).toHaveAccessibleName(/^2 open questions/);
      await expectQueued(page, "Q100 (Strip icons)");
      await openQueue(page);
      await page.screenshot({ path: test.info().outputPath("queued-answers.png") });

      // He takes it back: the card is there again, with its answer.
      await cancelQueuedMessage(page, "Q100 (Strip icons)");
      await expectQueueEmpty(page);
      await expect(pill).toContainText("1 answer not sent · 3 open questions");
      await expect(page.getByTestId("user-message").filter({ hasText: "Q100 (" })).toHaveCount(0);

      await tapQuestionsPill(page);
      await send.click({ delay: 900 });
      await expectDeliveredOnce(page, "Q100 (Strip icons)");
      await expect(page.getByTestId("open-question-Q100")).toHaveCount(0);

      await page.getByTestId("open-question-Q101-pick").tap();
      await send.tap();
      await expect(page.getByTestId("open-question-Q101")).toHaveCount(0);
      await closeQuestionsSheet(page);
      await expect(pill).toHaveAccessibleName(/^1 open question/);
      await sendQueuedMessageNow(page, "Q101 (Needs you icon)");
      await expectDeliveredOnce(page, "Q101 (Needs you icon)");
      await workspace.client.waitForAgentUpsert(
        workspace.agentId,
        (snapshot) => openLabels(snapshot) === "Q104",
        30_000,
      );
    } finally {
      await workspace.cleanup();
    }
  });
});

test.describe("phone width, taking an answer back", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Change takes a pick back on every device; typed words stay", async ({ page }) => {
    const workspace = await seedQuestions("open-questions-change-");
    const other = await page.context().newPage();
    const summary = page.getByTestId("open-questions-summary");
    try {
      await primeAdditionalPage(other);
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("open-questions-pill");
      await expect(pill).toContainText("3 open questions", { timeout: 30_000 });
      await tapQuestionsPill(page);

      await page.getByTestId("open-question-Q100-pick").tap();
      await expect(page.getByTestId("open-question-Q100-answered")).toBeVisible();
      await expect(summary).toHaveText("1 of 3 answered · 2 stay open");
      await page.screenshot({ path: test.info().outputPath("change-before-phone.png") });

      await page.getByTestId("open-question-Q100-change").tap();
      await expect(page.getByTestId("open-question-Q100")).toBeVisible();
      await expect(summary).toHaveText("0 of 3 answered · 3 stay open");
      await expect(page.getByTestId("open-questions-copy")).toBeDisabled();
      await page.screenshot({ path: test.info().outputPath("change-after-phone.png") });

      // The cleared answer reaches the host, so another device does not show the old pick.
      await workspace.client.waitForAgentUpsert(
        workspace.agentId,
        (snapshot) => {
          const answer = hostAnswer(snapshot, "Q100");
          return answer?.pick === false && answer.text === "";
        },
        30_000,
      );
      await openAgentRoute(other, workspace);
      await other.getByTestId("open-questions-pill").click();
      await expect(other.getByTestId("open-question-Q100")).toBeVisible();
      await expect(other.getByTestId("open-questions-summary")).toHaveText(
        "0 of 3 answered · 3 stay open",
      );

      // A pick made on this device lights "Go with pick" in the other device's open card; tapping
      // the lit button there takes the pick back and the card stays open.
      await page.getByTestId("open-question-Q101-pick").tap();
      await expect(summary).toHaveText("1 of 3 answered · 2 stay open");
      await expect(other.getByTestId("open-questions-summary")).toHaveText(
        "1 of 3 answered · 2 stay open",
        { timeout: 30_000 },
      );
      await other.getByTestId("open-question-Q101-pick").click();
      await expect(other.getByTestId("open-question-Q101")).toBeVisible();
      await expect(other.getByTestId("open-questions-summary")).toHaveText(
        "0 of 3 answered · 3 stay open",
      );
      await expect(summary).toHaveText("0 of 3 answered · 3 stay open", { timeout: 30_000 });

      // Typed words stay on Change, ready to edit.
      const field = page.getByTestId("open-question-Q104-text");
      await field.fill("round chips first");
      await field.press("Enter");
      // The sheet shrinks to the folded card, so the button moves: a tap may land beside it.
      await expect(async () => {
        await page.getByTestId("open-question-Q104-change").tap({ timeout: 2_000 });
        await expect(field).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      await expect(field).toHaveValue("round chips first");
      await expect(summary).toHaveText("1 of 3 answered · 2 stay open");
    } finally {
      await other.close();
      await workspace.cleanup();
    }
  });
});

test("Copy answers copies what Send would send and leaves every question open", async ({
  page,
}) => {
  const workspace = await seedQuestions("open-questions-copy-");
  try {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await openAgentRoute(page, workspace);
    await openQuestions(page);
    const copy = page.getByTestId("open-questions-copy");
    await expect(copy).toBeDisabled();

    await page.getByTestId("open-question-Q100-pick").click();
    await page.getByTestId("open-question-Q104-text").fill("round chips first");
    await expect(copy).toBeEnabled();
    await page.screenshot({ path: test.info().outputPath("questions-copy-desktop.png") });

    await copy.click();
    await expect(copy).toHaveAccessibleName("Copied");
    await page.screenshot({ path: test.info().outputPath("questions-copy-desktop-after.png") });
    await expect.poll(() => readClipboard(page)).toBe(EXPECTED_COPY);
    await expect(page.getByTestId("open-questions-summary")).toHaveText(
      "2 of 3 answered · 1 stay open",
    );
    await expect(page.getByTestId("user-message").filter({ hasText: "Q100" })).toHaveCount(0);
    await expect(copy).toHaveAccessibleName("Copy answers", { timeout: 5_000 });

    // Pasted right behind other words they still get lines of their own, and answer their questions.
    await page.keyboard.press("Escape");
    const box = composerLocator(page);
    await box.click();
    await box.pressSequentially("see what we can do");
    await box.press("ControlOrMeta+v");
    await box.press("Enter");
    await expect(page.getByTestId("user-message").last()).toContainText("see what we can do");
    await expect(page.getByTestId("open-questions-pill")).toHaveText(/1 open question/);
    await workspace.client.waitForAgentUpsert(
      workspace.agentId,
      (snapshot) => openLabels(snapshot) === "Q101",
      30_000,
    );
  } finally {
    await workspace.cleanup();
  }
});

test("a half answer shows on a second device", async ({ page }) => {
  const workspace = await seedQuestions("open-questions-sync-");
  const other = await page.context().newPage();
  try {
    await primeAdditionalPage(other);
    await openAgentRoute(page, workspace);
    await openQuestions(page);
    await page.getByTestId("open-question-Q101-pick").click();
    const words = page.getByTestId("open-question-Q104-text");
    await words.fill("round chips first");
    // Without Enter they are a draft on the other device, which its Send skips.
    await words.press("Enter");
    await page.screenshot({ path: test.info().outputPath("questions-bar-desktop.png") });

    await workspace.client.waitForAgentUpsert(
      workspace.agentId,
      (snapshot) =>
        (snapshot as Pick<AgentSnapshotPayload, "openQuestions">).openQuestions?.find(
          (question) => question.id === "Q104",
        )?.answer?.text === "round chips first",
      30_000,
    );

    await openAgentRoute(other, workspace);
    await openQuestions(other);
    await expect(other.getByTestId("open-question-Q101-answered")).toBeVisible();
    await expect(other.getByTestId("open-questions-summary")).toHaveText(
      "2 of 3 answered · 1 stay open",
    );
  } finally {
    await other.close();
    await workspace.cleanup();
  }
});
