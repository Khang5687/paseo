import type { Locator } from "@playwright/test";
import {
  boardButton,
  boxOf,
  expectInReach,
  expectNoKeyInKey,
  expectNoStreet,
  expectStreetLive,
  focusChat,
  openBoard,
  pickGraphics,
  press,
  sendFromReview,
  tapPerson,
} from "../support/helpers/control-board";
import {
  cleanChatRound,
  expectOwnAnswersOnly,
  seedAsking,
  seedChatRound,
  seedFailed,
  seedFinished,
  seedTwoWaitingChats,
  type Seeded,
} from "../support/helpers/control-board-chats";
import { expect, test, type Page } from "../support/fixtures";
import { openAgentRoute, type MockAgentWorkspace } from "../support/helpers/mock-agent";

// Control board: two chats end with ❓ questions. The board shows one chat at a time; the owner
// answers a card in each, one SEND sends each chat only its own answers, the fully answered chat
// leaves the board and the skipped card stays. Driven by taps. The iPad and a Mac window have a
// layout of their own: control-board-wide.spec.ts.

/** On a phone the big area is above the list: a tapped row has to bring him up to its chat. */
async function expectRowTapScrollsUp(page: Page, { alpha, beta }: Seeded): Promise<void> {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Expected a viewport");
  // Short enough that the list and the top of the page never show together.
  await page.setViewportSize({ width: viewport.width, height: 560 });
  const alphaBig = await focusChat(page, alpha, true);
  const row = page.getByTestId(`board-next-${beta.workspaceId}`);
  await row.scrollIntoViewIfNeeded();
  await expect(alphaBig.getByTestId("board-crumb-project")).not.toBeInViewport();
  await row.tap();
  const betaBig = page.getByTestId(`board-chat-${beta.workspaceId}`);
  await expect(betaBig.getByTestId("board-crumb-project")).toBeInViewport();
  await page.setViewportSize(viewport);
}

async function openBoardOnPhone(page: Page, from: MockAgentWorkspace): Promise<void> {
  await openAgentRoute(page, from);
  // The menu button works once the chat has loaded; a tap during the spinner is lost.
  await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Open menu", exact: true }).tap();
  await boardButton(page).tap();
  await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
}

async function answerAndSend(page: Page, { alpha, beta }: Seeded, shot: string) {
  await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });

  const alphaBig = await focusChat(page, alpha, true);
  await expect(alphaBig.getByTestId("board-question-Q401")).toBeVisible();
  await alphaBig.getByTestId("board-question-Q400-pick").tap();
  await expect(alphaBig.getByTestId("board-question-Q400-answered")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath(`${shot}-answered.png`) });

  const betaBig = await focusChat(page, beta, true);
  await betaBig.getByTestId("board-question-Q500-text").fill("cards in a list");
  await betaBig.getByTestId("board-question-Q500-set").tap();
  await expect(betaBig.getByTestId("board-question-Q500-answered")).toContainText(
    "cards in a list",
  );

  const legend = page.getByTestId("board-send-review");
  await expect(legend).toContainText("2 answers");
  await expect(legend).toContainText("2 projects");
  await page.screenshot({ path: test.info().outputPath(`${shot}-ready.png`) });
  await legend.tap();
  // The pick he took stays the agent's words.
  await expect(page.getByTestId("board-review")).toContainText("Agent's pick: blue");
  await page.screenshot({ path: test.info().outputPath(`${shot}-review.png`) });
  await page.getByTestId("board-view-close").tap();
  await sendFromReview(page, true);

  // Beta had one question and it was sent: the chat leaves the board. Alpha keeps its skipped card.
  await expect(page.getByTestId(`board-chat-${beta.workspaceId}`)).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.getByTestId(`board-next-${beta.workspaceId}`)).toHaveCount(0);
  const alphaAfter = await focusChat(page, alpha, true);
  await expect(alphaAfter.getByTestId("board-question-Q401")).toBeVisible();
  await expect(alphaAfter.getByTestId("board-question-Q400")).toHaveCount(0);
  await expect(alphaAfter.getByTestId("board-question-Q400-answered")).toHaveCount(0);
  await expect(legend).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath(`${shot}-after.png`) });
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the catch-up count opens READY, Mark read clears a row, Back keeps the chat", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const seeded: MockAgentWorkspace[] = [];
    try {
      const asking = await seedAsking("board-pho-ask-", "Asking", [
        { label: "Q801", title: "Width", pick: "full" },
      ]);
      seeded.push(asking);
      const done = await seedFinished("board-pho-done-", "Done chat", "Done: yes\n\nAll set.");
      seeded.push(done);
      const broken = await seedFailed("board-pho-broken-");
      seeded.push(broken);

      await openBoardOnPhone(page, asking);
      const big = page.getByTestId(`board-chat-${asking.workspaceId}`);
      await expect(big).toBeVisible({ timeout: 30_000 });
      const catchUp = page.getByTestId("board-catch-up").first();
      await expect(catchUp).toHaveAttribute("aria-label", "1 waiting · 1 finished · 1 failed", {
        timeout: 30_000,
      });
      // A half-typed answer survives every trip away.
      await big.getByTestId("board-question-Q801-text").fill("half typed");

      await catchUp.getByTestId("board-catch-up-finished").tap();
      const ready = page.getByTestId("board-ready-view");
      await expect(ready).toBeVisible();
      // The finished list holds only the finished chat.
      await expect(ready.getByTestId(`board-ready-${broken.workspaceId}`)).toHaveCount(0);
      const row = ready.getByTestId(`board-ready-${done.workspaceId}`);
      await expect(row).toBeVisible();
      // A reply waits for SEND across a reload, in its own box.
      const reply = ready.getByTestId(`board-ready-reply-text-${done.workspaceId}`);
      await ready.getByTestId(`board-ready-reply-key-${done.workspaceId}`).tap();
      await reply.fill("go on with the next one");
      await page.reload();
      await expect(page.getByTestId("board-send-review")).toContainText("2 answers", {
        timeout: 30_000,
      });
      await catchUp.getByTestId("board-catch-up-finished").tap();
      await expect(reply).toHaveValue("go on with the next one");
      await reply.fill("");
      await expect(page.getByTestId("board-send-review")).toContainText("1 answer");
      await ready.getByTestId(`board-ready-mark-read-${done.workspaceId}`).tap();
      await expect(row).toHaveCount(0, { timeout: 30_000 });
      await expect(catchUp).toHaveAttribute("aria-label", "1 waiting · 1 failed");

      await page.getByTestId("board-view-close").tap();
      await expect(big).toBeVisible();
      await big.getByTestId("board-crumb-project").tap();
      const project = page.getByTestId("board-project");
      await expect(project).toBeVisible();
      await expect(project.getByTestId(`board-project-chat-${asking.workspaceId}`)).toBeVisible();
      await project.getByTestId("board-project-page").tap();
      await expect(page.getByTestId("project-page-screen")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("header-back-button").tap();
      await expect(page.getByTestId("board-project")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("board-view-close").tap();
      await expect(big).toBeVisible();
      // Typed words are kept as the answer: the card folds to them.
      await expect(big.getByTestId("board-question-Q801-answered")).toContainText("half typed");
    } finally {
      for (const chat of seeded.toReversed()) await chat.cleanup();
    }
  });

  test("the street is a strip on a phone, opens full, and is still there after a chat", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const seeded = await seedTwoWaitingChats("board-street-phone-");
    try {
      await openBoardOnPhone(page, seeded.alpha);
      await expect(page.getByTestId(`board-next-${seeded.beta.workspaceId}`)).toBeVisible({
        timeout: 30_000,
      });
      await pickGraphics(page, "low", true);
      await expect(page.getByTestId("board-street-small")).toBeVisible();
      await expectStreetLive(page);

      await page.getByTestId("board-street-size").tap();
      await expect(page.getByTestId("board-street-full")).toBeVisible();
      await expect(page.getByTestId("board-send")).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("board-street-phone-full.png") });
      await tapPerson(page, seeded.beta);
      await expect(page.getByTestId("board-street-small")).toBeVisible();
      await expect(page.getByTestId(`board-chat-${seeded.beta.workspaceId}`)).toBeVisible();

      // Away and back: the page stayed loaded.
      await page.getByTestId("board-back").tap();
      await expect(page.getByTestId("board-screen")).toHaveCount(0);
      await expect(page.getByTestId("board-scene-view")).toHaveCSS("opacity", "0");
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await boardButton(page).tap();
      await expectStreetLive(page);

      await pickGraphics(page, "off", true);
      await expectNoStreet(page);
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });

  test("the Board button in the bottom pill opens the board and one SEND answers two chats", async ({
    page,
  }) => {
    const seeded = await seedTwoWaitingChats("board-phone-");
    try {
      await openAgentRoute(page, seeded.alpha);
      // The menu button works once the chat has loaded; a tap during the spinner is lost.
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      const button = boardButton(page);
      await expect(button).toHaveAccessibleName("Board");
      // The chip row is back to its two even lines: no Board there.
      await expect(
        page.getByTestId("sidebar-project-chip-row").getByText("Board", { exact: true }),
      ).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("board-pill.png") });
      await button.tap();
      await expectRowTapScrollsUp(page, seeded);
      await answerAndSend(page, seeded, "board-phone");
      await page.getByTestId("board-back").tap();
      await expect(page.getByTestId("board-screen")).toHaveCount(0);
      await expectOwnAnswersOnly(page, seeded);
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });
});

// The chat beside its question (docs/control-board.md): Open keeps the owner on the board, with the
// app's own conversation next to the cards.

/** Opens the chat of the question in focus and waits for the conversation. */
async function openChatSide(page: Page, chat: MockAgentWorkspace, tap: boolean): Promise<Locator> {
  const big = await focusChat(page, chat, tap);
  await press(big.getByTestId("board-open-chat"), tap);
  const side = page.getByTestId("board-chat-side");
  await expect(side.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("board-screen")).toBeVisible();
  await expectNoKeyInKey(page);
  return side;
}

/** The invoices chat fills the chat side: its own first message shows there. */
async function expectInvoicesChat(side: Locator): Promise<void> {
  await expect(side.getByTestId("user-message").first()).toContainText("Plan Invoices.", {
    timeout: 30_000,
  });
}

function shootTo(page: Page, name: string) {
  return page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test.describe("the chat beside its question, phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the chat fills the screen and its question pulls up to be answered", async ({ page }) => {
    test.setTimeout(180_000);
    const round = await seedChatRound("board-pull-");
    try {
      const { login, invoices } = round;
      await openBoardOnPhone(page, round.idle);
      const side = await openChatSide(page, login, true);
      const bar = page.getByTestId("board-chat-question-bar");
      await expect(bar).toContainText("Button color");
      expect((await boxOf(side)).width).toBe(390);
      const composer = side.getByRole("textbox", { name: "Message agent..." });
      const composerBox = await boxOf(composer);
      expect(composerBox.y + composerBox.height).toBeLessThanOrEqual((await boxOf(bar)).y);
      await shootTo(page, "phone-390x844-chat");

      await bar.tap();
      const big = page.getByTestId(`board-chat-${login.workspaceId}`);
      await big.getByTestId("board-question-Q901-pick").tap();
      await expect(big.getByTestId("board-question-Q901-answered")).toBeVisible();
      await shootTo(page, "phone-390x844-question");

      // Down again: the bar names the question still open. Up: Next chat takes both along.
      await bar.tap();
      await expect(bar).toContainText("Password rule");
      await bar.tap();
      // Both answered: SEND is what is left, inside the pulled-up question.
      await big.getByTestId("board-question-Q902-pick").tap();
      await bar.tap();
      await expect(bar).toContainText("Answered, tap SEND");
      await expect(bar).toContainText("Pull up to send");
      await shootTo(page, "phone-390x844-answered");
      await bar.tap();
      await page.getByTestId("board-next-chat").tap();
      await expect(page.getByTestId(`board-chat-${invoices.workspaceId}`)).toBeVisible();
      await expectInvoicesChat(side);

      // SEND keeps its place under the question.
      await expect(page.getByTestId("board-send-review")).toContainText("2 answers");
      await page.getByTestId("board-send").tap();
      await expect(page.getByTestId("board-send-review")).toHaveCount(0, { timeout: 30_000 });

      // Full chat and back, by tapping.
      await bar.tap();
      await side.getByTestId("board-chat-full").tap();
      await expect(page.getByTestId("board-screen")).toHaveCount(0);
      const back = page.getByTestId("workspace-back-to-board").filter({ visible: true });
      await expect(back).toBeVisible({ timeout: 30_000 });
      // Two icons, no words: the header's width is for the chat's title.
      await expect(back).toHaveText("");
      expect((await boxOf(back)).width).toBeLessThan(64);
      await shootTo(page, "phone-390x844-full-chat");
      await back.tap();
      await expectInvoicesChat(side);
      await side.getByTestId("board-chat-close").tap();
      await expect(side).toHaveCount(0);
      await expect(page.getByTestId(`board-chat-${invoices.workspaceId}`)).toBeVisible();
    } finally {
      await cleanChatRound(round);
    }
  });
});

test.describe("the chat beside its question, a phone on its side", () => {
  test.use({ viewport: { width: 1180, height: 820 } });

  test("a low window keeps the whole question, alone and beside the chat", async ({ page }) => {
    test.setTimeout(240_000);
    const round = await seedChatRound("board-low-");
    try {
      await openBoard(page, round.idle);
      const big = await focusChat(page, round.login, false);
      const pick = big.getByTestId("board-question-Q901-pick");
      // Down to the least height a phone's bars leave; the side lists are further down the page.
      for (const size of [
        { width: 667, height: 375 },
        { width: 844, height: 345 },
        { width: 844, height: 390 },
      ]) {
        await page.setViewportSize(size);
        for (const key of [
          pick,
          page.getByTestId("board-next-chat"),
          page.getByTestId("board-send"),
        ]) {
          await expect(key).toBeInViewport({ ratio: 1 });
        }
        await expect(page.getByTestId("board-count-need-you")).not.toBeInViewport();
        await shootTo(page, `low-${size.width}x${size.height}`);
      }
      const side = await openChatSide(page, round.login, false);
      const [question, chat] = [await boxOf(big), await boxOf(side)];
      expect(question.x + question.width).toBeLessThan(chat.x);
      for (const height of [345, 390]) {
        await page.setViewportSize({ width: 844, height });
        for (const key of [
          pick,
          big.getByTestId("board-question-Q901-text"),
          page.getByTestId("board-next-chat"),
          page.getByTestId("board-send"),
        ]) {
          await expectInReach(key);
        }
        await shootTo(page, `low-844x${height}-chat`);
      }
      await side.getByTestId("board-chat-close").click();
      await expect(side).toHaveCount(0);
      await pick.click();
      await expect(big.getByTestId("board-question-Q901-answered")).toBeVisible();
    } finally {
      await cleanChatRound(round);
    }
  });
});
