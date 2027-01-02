import type { Locator } from "@playwright/test";
import { refuseNextAgentMessage } from "../support/helpers/agent-message-gate";
import {
  boardButton,
  boxOf,
  expectInReach,
  expectInside,
  expectNoStreet,
  expectReplyInsideChat,
  expectStreetLive,
  expectWordsRead,
  focusChat,
  openBoard,
  pickGraphics,
  sendFromReview,
  tapPerson,
} from "../support/helpers/control-board";
import {
  cleanChatRound,
  expectOwnAnswersOnly,
  PICTURE_ALT,
  seedAsking,
  seedChatRound,
  seedFailed,
  seedFinished,
  seedIdleChat,
  seedPermission,
  seedTwoWaitingChats,
  STEPS_REPLY,
  TODO_REPLY,
  type Seeded,
} from "../support/helpers/control-board-chats";
import { expect, test, type Page } from "../support/fixtures";
import { openAgentRoute, type MockAgentWorkspace } from "../support/helpers/mock-agent";
import { readReplicaCache } from "../support/helpers/replica-cache-storage";

// The wide board (docs/control-board.md, "The wide board"): an iPad either way up and a Mac window.
// The chats are on the left; the street, the chat he picked and its answer box on the right.

const SIDEWAYS = { width: 1180, height: 820 };
const UPRIGHT = { width: 820, height: 1180 };
/** An iPad's keyboard, on its side. */
const KEYBOARD_HEIGHT = 330;

function shoot(page: Page, name: string): Promise<Buffer> {
  return page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

function readClipboard(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

function panelOf(page: Page, chat: MockAgentWorkspace): Locator {
  return page.getByTestId(`board-chat-${chat.workspaceId}`);
}

function rowOf(page: Page, chat: MockAgentWorkspace): Locator {
  return page.getByTestId(`board-next-${chat.workspaceId}`);
}

async function openRow(page: Page, chat: MockAgentWorkspace): Promise<Locator> {
  await rowOf(page, chat).click();
  const panel = panelOf(page, chat);
  await expect(panel).toBeVisible();
  return panel;
}

const LONG_BODY =
  "Right now the header scrolls away with the page, so on a phone the way back is gone after two swipes. " +
  "Keeping it costs 56 pixels on every screen, and on the small phones that is one whole row of the list. " +
  "Hiding it on the way down and showing it on the way up is what most apps do, but two of the testers said " +
  "that it felt jumpy, and the video call bar would sit right under it.";

const LONG_ASKS = Array.from({ length: 6 }, (_, index) => ({
  label: `Q${801 + index}`,
  title: `What does the header do while he scrolls the list, part ${index + 1}, and who decides it later`,
  body: LONG_BODY,
  pick: "Keep it in place on tablets and hide it on phones, and look at it again after the next test round with real people",
}));

const LONG_REPLY = [
  "Done: yes",
  "",
  ...Array.from(
    { length: 60 },
    (_, index) =>
      `${index + 1}. The check of part ${index + 1} passed, with its shot in the folder.`,
  ),
].join("\n");

interface AllKinds {
  questions: MockAgentWorkspace;
  steps: MockAgentWorkspace;
  permission: MockAgentWorkspace;
  finished: MockAgentWorkspace;
}

async function expectQuestionKeysInReach(page: Page, chats: AllKinds): Promise<void> {
  await page.getByTestId("board-count-need-you").click();
  const questions = await openRow(page, chats.questions);
  for (const { label } of LONG_ASKS) {
    await questions.getByTestId(`board-ask-${label}`).click();
    await expect(questions.getByTestId(`board-question-${label}`)).toBeVisible();
    await expectInReach(questions.getByTestId(`board-question-${label}-pick`));
    await expectInReach(questions.getByTestId(`board-question-${label}-text`));
  }
  await expectInReach(page.getByTestId("board-send"));
}

/** Every key that answers an ask, in every kind of box, with no scroll. */
async function expectKeysInReach(page: Page, chats: AllKinds): Promise<void> {
  await expectQuestionKeysInReach(page, chats);
  const steps = await openRow(page, chats.steps);
  await expectInReach(steps.getByTestId("board-big-run-C4"));
  for (const key of await steps.getByTestId(/^board-big-(skip|done)-/).all()) {
    await expectInReach(key);
  }
  const permission = await openRow(page, chats.permission);
  for (const name of ["Allow once", "Always allow", "Deny"]) {
    await expectInReach(permission.getByRole("button", { name, exact: true }));
  }
  await page.getByTestId("board-count-ready").click();
  const finished = await openRow(page, chats.finished);
  await expectInReach(finished.getByTestId("board-held-mark-read"));
  await expectInReach(finished.getByRole("textbox", { name: "Message agent..." }));
  await expectInReach(page.getByTestId("board-send"));
}

/**
 * The room an iPad's keyboard leaves. A browser has none, so the board gets the room taken away.
 * The street does not know, and keeps its whole band where a keyboard leaves it a slice.
 */
async function withKeyboardRoom(page: Page, run: () => Promise<void>): Promise<void> {
  const style = await page.addStyleTag({
    content: `[data-testid="board-screen"] { padding-bottom: ${KEYBOARD_HEIGHT}px !important; }`,
  });
  await run();
  await style.evaluate((element) => element.parentNode?.removeChild(element));
}

/** One of each block an agent writes, with a code block of each kind. */
const MARKDOWN_BODY = [
  "which one opens the last chat?",
  "",
  "- **A.** Straight to `the last chat`, see [the notes](https://example.com/notes).",
  "",
  "| way | taps |",
  "| --- | --- |",
  "| A | 1 |",
  "",
  "> One tap is enough.",
  "",
  "```ts",
  'const back = "home"; // the way out',
  "```",
  "",
  "```sh",
  "npm run check",
  "```",
].join("\n");

for (const [device, viewport] of [
  ["a phone", { width: 390, height: 844 }],
  ["an iPad", SIDEWAYS],
] as const) {
  test.describe(`the board in a light app theme on ${device}`, () => {
    test.use({ viewport });

    test("shows every word of what the agent asks", async ({ page }) => {
      test.setTimeout(180_000);
      await page.addInitScript(() =>
        localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: "light" })),
      );
      const seeded: MockAgentWorkspace[] = [];
      try {
        const asking = await seedAsking("board-light-ask-", "Lock screen", [
          {
            label: "Q1",
            title: "Which way",
            body: MARKDOWN_BODY,
            pick: "**A**, straight to the `last chat`, see [the notes](https://example.com/notes)",
          },
        ]);
        seeded.push(asking);
        const boxed = await seedPermission(
          "board-light-box-",
          "Emit synthetic questions: two free-write questions.",
        );
        seeded.push(boxed);
        const planned = await seedPermission(
          "board-light-plan-",
          "Emit a synthetic plan approval.",
        );
        seeded.push(planned);
        await openAgentRoute(page, asking);
        await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
        // Straight onto the board: its Markdown comes before the parser has loaded.
        await page.goto("/board");

        const question = (await focusChat(page, asking, false)).getByTestId("board-question-Q1");
        await expect(question.getByText("npm")).toBeVisible();
        await expectWordsRead(question);
        await question.getByText("npm").scrollIntoViewIfNeeded();
        await shoot(page, "light-question");

        // Half an answer brings a key that was not there, and the card draws it alone.
        const box = await focusChat(page, boxed, false);
        await box.getByRole("textbox").first().fill("git@example.com:me/app.git");
        await expect(box.getByText("Send what I have")).toBeVisible();
        await expectWordsRead(box.getByTestId("question-form-card"));
        await shoot(page, "light-box");

        const plan = await focusChat(page, planned, false);
        await shoot(page, "light-plan");
        await expectWordsRead(plan.getByTestId("permission-plan-card"));
      } finally {
        for (const chat of seeded) await chat.cleanup();
      }
    });
  });
}

for (const size of [SIDEWAYS, UPRIGHT]) {
  const name = `${size.width}x${size.height}`;
  test.describe(`the wide board, ${name}`, () => {
    test.use({ viewport: size });

    test("keeps every key that answers in reach, whatever the ask", async ({ page }) => {
      test.setTimeout(400_000);
      const seeded: MockAgentWorkspace[] = [];
      const seed = async (chat: Promise<MockAgentWorkspace>) => {
        seeded.push(await chat);
        return seeded[seeded.length - 1];
      };
      try {
        const chats: AllKinds = {
          questions: await seed(seedAsking("board-reach-q-", "Header of the list", LONG_ASKS)),
          steps: await seed(seedFinished("board-reach-c-", "theLink", STEPS_REPLY)),
          permission: await seed(
            seedPermission("board-reach-p-", "Emit a synthetic permission for a long command."),
          ),
          finished: await seed(seedFinished("board-reach-f-", "Report", LONG_REPLY)),
        };
        await openBoard(page, chats.questions);
        const first = await openRow(page, chats.questions);
        await first.getByTestId("board-question-Q801-text").fill("only on tablets");
        await expect(page.getByTestId("board-send-review")).toContainText("1 answer");

        await expectNoStreet(page);
        await expectKeysInReach(page, chats);
        await shoot(page, `reach-${name}-finished`);
        await withKeyboardRoom(page, () => expectKeysInReach(page, chats));
        // A Mac window as low as the board goes before it is a phone's.
        await page.setViewportSize({ width: size.width, height: 500 });
        await expectKeysInReach(page, chats);
        await page.setViewportSize(size);

        await pickGraphics(page, "low", false);
        await expectStreetLive(page);
        await expectKeysInReach(page, chats);
        await page.getByTestId("board-count-need-you").click();
        await openRow(page, chats.permission);
        await shoot(page, `reach-${name}-permission`);
        await openRow(page, chats.steps);
        await shoot(page, `reach-${name}-steps`);
        await openRow(page, chats.questions);
        await shoot(page, `reach-${name}-question`);
        await withKeyboardRoom(page, async () => {
          await expectQuestionKeysInReach(page, chats);
          await shoot(page, `reach-${name}-keyboard`);
        });

        await page.getByTestId("board-street-size").click();
        await expect(page.getByTestId("board-street-big")).toBeVisible();
        await expectInReach(page.getByTestId("board-send"));
        await expectInReach(page.getByTestId("board-street-back"));
        await shoot(page, `reach-${name}-big`);
      } finally {
        for (const chat of seeded.toReversed()) await chat.cleanup();
      }
    });
  });
}

const ONE_WORD = "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenverordnung";
const LONG_NAME = "Header, verse size and daily reminder of the reading plan on small phones";

test.describe("many chats on the wide board", () => {
  test.use({ viewport: SIDEWAYS });

  test("the list, the head and the box hold twenty chats and names of any length", async ({
    page,
  }) => {
    test.setTimeout(600_000);
    const seeded: MockAgentWorkspace[] = [];
    const seed = async (chat: Promise<MockAgentWorkspace>, title: string) => {
      const made = await chat;
      seeded.push(made);
      await made.client.setWorkspaceTitle(made.workspaceId, title);
      return made;
    };
    try {
      const long = await seed(seedAsking("board-many-long-", "Long", LONG_ASKS), LONG_NAME);
      const word = await seed(
        seedAsking("board-many-word-", "Word", [
          { label: "Q821", title: ONE_WORD, body: `${ONE_WORD}?`, pick: ONE_WORD },
        ]),
        ONE_WORD,
      );
      const choices = await seed(seedPermission("board-many-choices-"), "Widget colors");
      for (let index = 1; index <= 16; index += 1) {
        await seed(
          seedAsking(`board-many-${index}-`, `Topic ${index}`, [
            { label: `Q${830 + index}`, title: `Point ${index}`, pick: "yes" },
          ]),
          `Topic ${index}`,
        );
      }
      const last = seeded[seeded.length - 1];
      const broken = await seed(seedFailed("board-many-broken-"), "Broken build");

      await openBoard(page, long);
      await expect(page.getByTestId("board-count-need-you")).toHaveAccessibleName("Needs you: 19");
      await pickGraphics(page, "low", false);
      await expectStreetLive(page);

      for (const size of [SIDEWAYS, UPRIGHT, { width: 1920, height: 1080 }]) {
        const at = `${size.width}x${size.height}`;
        await page.setViewportSize(size);
        await page.getByTestId("board-count-need-you").click();
        for (const [name, chat] of [
          ["long", long],
          ["word", word],
          ["choices", choices],
          ["last", last],
        ] as const) {
          // Its row may be below the fold; the pick scrolls to it and the list stays there.
          await openRow(page, chat);
          await expectInReach(page.getByTestId("board-next-chat"));
          await expectInReach(page.getByTestId("board-send"));
          await expectInside(rowOf(page, chat), page.getByTestId("board-list"));
          const list = await boxOf(page.getByTestId("board-list"));
          const panel = await boxOf(panelOf(page, chat));
          expect(panel.x).toBeGreaterThan(list.x + list.width);
          expect(panel.x + panel.width).toBeLessThanOrEqual(size.width);
          if (chat === word) await expectReplyInsideChat(panelOf(page, word));
          await shoot(page, `many-${at}-${name}`);
        }
        await page.getByTestId("board-count-ready").click();
        await openRow(page, broken);
        await expectInReach(page.getByTestId("board-send"));
        await shoot(page, `many-${at}-failed`);
      }
    } finally {
      for (const chat of seeded.toReversed()) await chat.cleanup();
    }
  });
});

/** Takes the agent's pick; the box goes on by itself. */
async function takePick(panel: Locator, label: string): Promise<void> {
  await panel.getByTestId(`board-question-${label}-pick`).click();
  await expect(panel.getByTestId(`board-question-${label}-pick`)).toHaveCount(0);
}

test.describe("the owner's round on the wide board", () => {
  test.use({ viewport: SIDEWAYS });

  test("ten answers, one command, three results, one project", async ({ page }) => {
    test.setTimeout(300_000);
    const seeded: MockAgentWorkspace[] = [];
    const seed = async (chat: Promise<MockAgentWorkspace>) => {
      seeded.push(await chat);
      return seeded[seeded.length - 1];
    };
    try {
      const one = await seed(
        seedAsking("board-loop-one-", "Site copy", [
          { label: "Q701", title: "Hero line", pick: "short" },
          { label: "Q702", title: "Colors", pick: "blue" },
          { label: "Q703", title: "Fonts", pick: "serif" },
          { label: "Q704", title: "Footer", pick: "plain" },
        ]),
      );
      const two = await seed(
        seedAsking("board-loop-two-", "App menu", [
          { label: "Q711", title: "Order", pick: "by use" },
          { label: "Q712", title: "Icons", pick: "outline" },
          { label: "Q713", title: "Labels", pick: "short" },
        ]),
      );
      const three = await seed(
        seedAsking("board-loop-three-", "Docs", [
          { label: "Q721", title: "Tone", pick: "plain" },
          { label: "Q722", title: "Length", pick: "short" },
          { label: "Q723", title: "Pictures", pick: "yes" },
        ]),
      );
      const command = await seed(seedFinished("board-loop-cmd-", "Demo page", TODO_REPLY));
      const report = await seed(seedFinished("board-loop-report-", "Report", LONG_REPLY));
      const build = await seed(seedFinished("board-loop-build-", "Build", "Done: yes\n\nBuilt."));
      const broken = await seed(seedFailed("board-loop-broken-"));

      await openBoard(page, one);
      const needYou = page.getByTestId("board-count-need-you");
      const finished = page.getByTestId("board-count-ready");
      const nextChat = page.getByTestId("board-next-chat");
      const legend = page.getByTestId("board-send-review");
      await expect(needYou).toHaveAccessibleName("Needs you: 4", { timeout: 30_000 });
      await expect(finished).toHaveAccessibleName("Finished: 3", { timeout: 30_000 });
      await expect(legend).toContainText("No answers yet");

      // An answer brings the next open question, round to the ones he left out.
      const site = panelOf(page, one);
      await expect(site.getByTestId("board-question-Q701")).toBeVisible();
      await expect(site.getByTestId("user-message").first()).toContainText("Plan Site copy.");
      await takePick(site, "Q701");
      await expect(site.getByTestId("board-question-Q702")).toBeVisible();
      await site.getByTestId("board-ask-Q704").click();
      await takePick(site, "Q704");
      await expect(site.getByTestId("board-question-Q702")).toBeVisible();
      await takePick(site, "Q702");
      await takePick(site, "Q703");
      const answers = page.getByTestId("board-dock-answers");
      await expect(answers).toContainText("All 4 answered. Nothing is sent yet.");
      await expect(rowOf(page, one)).toContainText("Answered. Press Send");
      await expect(needYou).toHaveAccessibleName("Needs you: 3");
      await shoot(page, "round-answers");

      await nextChat.click();
      const menu = panelOf(page, two);
      await takePick(menu, "Q711");
      await menu.getByTestId("board-question-Q712-text").fill("filled, not outline");
      await menu.getByTestId("board-question-Q712-set").click();
      await takePick(menu, "Q713");
      await expect(answers).toContainText("filled, not outline");
      await nextChat.click();
      await expect(panelOf(page, three)).toBeVisible();
      await page.getByTestId("board-all-picks").click();
      await expect(answers).toContainText("All 3 answered.");
      await expect(legend).toContainText("10 answers");
      await expect(legend).toContainText("3 chats");

      // The last one waits only on a command. It runs in the box, with the chat still over it.
      await nextChat.click();
      const demo = panelOf(page, command);
      await demo.getByTestId("board-big-run-C1").click();
      const run = demo.getByTestId(/^board-todo-run-view-/);
      await shoot(page, "round-run");
      await run.getByTestId("code-run-confirm").click();
      // The clean run ticks the to-do off, and its output stays until he closes it.
      await expect(needYou).toHaveAccessibleName("Needs you: 0", { timeout: 30_000 });
      await expect(run).toContainText("exit 0");
      await page.getByTestId("board-todo-run-close").click();
      await expect(run).toHaveCount(0);
      await expect(demo).toBeVisible();
      await expect(needYou).toHaveAccessibleName("Needs you: 0");
      await expect(nextChat).toHaveCount(0);
      // What it still asks of him has no command: the chat waits on nothing, and the row stays.
      await expect(rowOf(page, command)).toContainText("install the phone app by hand once");

      // Read every answer once more: take one out, change another.
      await legend.click();
      const review = page.getByTestId("board-review");
      for (const chat of [one, two, three]) {
        await expect(review.getByTestId(`board-review-chat-${chat.workspaceId}`)).toBeVisible();
      }
      await review.getByTestId("board-review-Q704-take-out").click();
      await expect(review.getByTestId("board-review-Q704")).toHaveCount(0);
      await expect(legend).toContainText("9 answers");
      await expect(page.getByTestId("board-all-picks-all-chats")).toBeVisible();
      await shoot(page, "round-review");
      await review.getByTestId("board-review-Q703-change").click();
      // Change takes the pick back, so the question is his to answer again.
      await expect(site.getByTestId("board-question-Q703")).toBeVisible();
      await expect(legend).toContainText("8 answers");
      await takePick(site, "Q703");
      await site.getByTestId("board-ask-Q704").click();
      await takePick(site, "Q704");
      await expect(legend).toContainText("10 answers");

      // Finished: the failed one first. Reading clears nothing; only Mark read does.
      await finished.click();
      await expect(
        page.getByTestId("board-list").locator('[data-testid^="board-next-"]').first(),
      ).toHaveAttribute("data-testid", `board-next-${broken.workspaceId}`);
      const failure = await openRow(page, broken);
      await expect(failure.getByTestId(`board-ready-error-${broken.workspaceId}`)).toContainText(
        "Requested mock provider failure",
      );
      await expectInReach(failure.getByTestId("board-try-again"));
      const reading = await openRow(page, report);
      await expect(reading.getByText("The check of part 60 passed")).toBeInViewport({
        timeout: 30_000,
      });
      await expect(rowOf(page, report)).toContainText("Done: yes");
      await openRow(page, build);
      // The agent of the command said "Noted." since.
      await expect(finished).toHaveAccessibleName("Finished: 4");
      await panelOf(page, build).getByTestId("board-held-mark-read").click();
      await expect(rowOf(page, build)).toHaveCount(0, { timeout: 30_000 });
      // It goes on to another one that is not read yet.
      await expect(panelOf(page, build)).toHaveCount(0);

      // A reply goes from the chat's own composer.
      await openRow(page, report);
      const composer = reading.getByRole("textbox", { name: "Message agent..." });
      await composer.fill("Thanks, ship the report.");
      await composer.press("Enter");
      await expect(
        reading.getByTestId("user-message").filter({ hasText: "Thanks, ship the report." }),
      ).toBeVisible({ timeout: 30_000 });

      // Look into one project, then its project page; Back keeps the board where it was.
      await needYou.click();
      await openRow(page, one);
      await page.getByTestId("board-crumb-project").click();
      await shoot(page, "round-project");
      const project = page.getByTestId("board-project");
      await expect(project.getByTestId(`board-project-chat-${one.workspaceId}`)).toBeVisible();
      await expect(project.getByTestId(`board-project-chat-${two.workspaceId}`)).toHaveCount(0);
      await project.getByTestId("board-project-page").click();
      await expect(page.getByTestId("project-page-screen")).toBeVisible({ timeout: 30_000 });
      await page.goBack();
      await expect(project).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("board-view-close").click();
      await expect(site.getByTestId("board-question-Q704-answered")).toBeVisible();

      await page.getByTestId("board-send").click();
      for (const chat of [one, two, three]) {
        await expect(rowOf(page, chat)).toHaveCount(0, { timeout: 30_000 });
      }
      await expect(legend).toContainText("No answers yet");
      // Nothing waits any more: the clock, and the results on their lamp.
      await expect(page.getByTestId("board-idle")).toContainText("Nothing needs you");
      await expect(page.getByTestId("board-clock")).toBeVisible();

      await openAgentRoute(page, two);
      await expect(page.getByTestId("user-message").filter({ hasText: "Q712" })).toContainText(
        "filled, not outline",
        { timeout: 30_000 },
      );
    } finally {
      for (const chat of seeded.toReversed()) await chat.cleanup();
    }
  });

  test("one SEND sends each chat its own answers and keeps what he left open", async ({ page }) => {
    test.setTimeout(120_000);
    const seeded = await seedTwoWaitingChats("board-desktop-");
    const { alpha, beta } = seeded;
    try {
      await openAgentRoute(page, alpha);
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("sidebar-project-rail-board")).toHaveCount(0);
      await boardButton(page).click();
      await takePick(await openRow(page, alpha), "Q400");
      const layout = await openRow(page, beta);
      await layout.getByTestId("board-question-Q500-text").fill("cards in a list");
      await layout.getByTestId("board-question-Q500-set").click();
      const legend = page.getByTestId("board-send-review");
      await expect(legend).toContainText("2 answers");
      await expect(legend).toContainText("2 chats");
      await sendFromReview(page, false);
      await shoot(page, "sent-from-review");
      await expect(rowOf(page, beta)).toHaveCount(0, { timeout: 30_000 });
      const left = await openRow(page, alpha);
      await expect(left.getByTestId("board-question-Q401")).toBeVisible();
      await expect(left.getByTestId("board-ask-Q400")).toHaveCount(0);
      await expect(legend).toContainText("No answers yet");
      await expectOwnAnswersOnly(page, seeded);
    } finally {
      await alpha.cleanup();
      await beta.cleanup();
    }
  });

  test("a chat that starts to wait washes the board in the asking colour", async ({ page }) => {
    const idle = await seedIdleChat("board-ask-");
    await idle.client.waitForFinish(idle.agentId, 30_000);
    let asking: MockAgentWorkspace | null = null;
    try {
      await openBoard(page, idle);
      await expect(page.getByTestId("board-idle")).toBeVisible();
      await expect(page.getByTestId("board-clock")).toBeVisible();
      await expect(page.getByTestId("board-wash")).toHaveCount(0);

      asking = await seedAsking("board-ask-chat-", "Asking chat", [
        { label: "Q600", title: "New ask", pick: "yes" },
      ]);
      await expect(page.getByTestId("board-wash")).toBeVisible({ timeout: 30_000 });
      const lamp = page.getByTestId("board-count-need-you");
      await expect(lamp).toHaveAttribute("data-flashing", "true");
      await expect(rowOf(page, asking)).toBeVisible();

      // A touch anywhere ends it at once.
      await page.getByTestId("board-list").click({ position: { x: 4, y: 4 } });
      await expect(page.getByTestId("board-wash")).toHaveCount(0);
      await expect(lamp).not.toHaveAttribute("data-flashing");
    } finally {
      await asking?.cleanup();
      await idle.cleanup();
    }
  });

  test("the cards are still on the board after the app is reopened", async ({ page }) => {
    test.setTimeout(240_000);
    const seeded = await seedTwoWaitingChats("board-reopen-");
    const permission = await seedPermission("board-reopen-permission-");
    try {
      // Only alpha is ever opened; beta and the permission chat are seen on the board alone.
      await openBoard(page, seeded.alpha);
      await expectWaitingCards(page, seeded, permission);
      await waitForSavedChats(page, [seeded.alpha, seeded.beta, permission]);

      await page.reload();
      await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
      await expectWaitingCards(page, seeded, permission);

      // The app reopened on one chat's page, then Board: that fetches only the chat on screen.
      await openBoard(page, seeded.beta);
      await expectWaitingCards(page, seeded, permission);
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
      await permission.cleanup();
    }
  });
});

async function expectWaitingCards(
  page: Page,
  { alpha, beta }: Seeded,
  permission: MockAgentWorkspace,
): Promise<void> {
  const colors = await focusChat(page, alpha, false);
  await expect.soft(colors.getByTestId("board-ask-Q400")).toBeVisible();
  const layout = await openRow(page, beta);
  await expect.soft(layout.getByTestId("board-question-Q500")).toBeVisible();
  // A choice in whole sentences is never cut to a key's one line.
  const choice = (await openRow(page, permission)).getByTestId(
    "permission-request-action-relative-date",
  );
  await expect.soft(choice).toBeVisible();
  expect.soft((await boxOf(choice)).height).toBeGreaterThan(60);
}

/** The app writes its saved copy a moment after a change; a reload before that proves nothing. */
async function waitForSavedChats(page: Page, chats: MockAgentWorkspace[]): Promise<void> {
  await expect
    .poll(
      async () => {
        const host = (await readReplicaCache(page))?.hosts?.[0];
        const saved = new Set(
          host?.agents.map((agent) => Reflect.get(Object(agent.snapshot), "id")),
        );
        return Boolean(host?.directorySync) && chats.every((chat) => saved.has(chat.agentId));
      },
      { timeout: 15_000 },
    )
    .toBe(true);
}

test.describe("the street of the wide board", () => {
  test.use({ viewport: SIDEWAYS });

  test("lies over the chat, grows to the whole side, and opens a tapped person's chat", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const seeded = await seedTwoWaitingChats("board-street-");
    const { alpha, beta } = seeded;
    try {
      await openBoard(page, alpha);
      await expect(rowOf(page, beta)).toBeVisible({ timeout: 30_000 });
      // Auto on a software GPU: no street, and the chat has its room.
      await expectNoStreet(page);
      await openRow(page, alpha);

      await pickGraphics(page, "low", false);
      await expectStreetLive(page);
      const rest = page.getByTestId("board-street-rest");
      const big = page.getByTestId("board-street-big");
      const dock = page.getByTestId("board-dock");
      const size = page.getByTestId("board-street-size");
      await expect(page.getByTestId("board-scene")).toHaveAttribute("aria-label", /\b2\b/);
      expect((await boxOf(rest)).height).toBeCloseTo(205, 0);
      await expect(dock).toBeVisible();
      // The name and its keys lie on the street and take their taps from it.
      await expectInReach(page.getByTestId("board-next-chat"));
      await expectInReach(page.getByTestId("board-chat-full"));

      await tapPerson(page, beta);
      await expect(panelOf(page, beta)).toBeVisible();
      await size.click();
      await expect(big).toBeVisible();
      await expect(dock).toBeHidden();
      await tapPerson(page, alpha);
      await expect(panelOf(page, alpha)).toBeVisible();
      await expect(rest).toBeVisible();

      await size.click();
      await page.getByTestId("board-street-back").click();
      await expect(rest).toBeVisible();

      // Escape closes the settings first and leaves the big street under them.
      await size.click();
      await expect(big).toBeVisible();
      await page.getByTestId("board-settings-key").click();
      await expect(page.getByTestId("board-settings")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("board-settings")).toHaveCount(0);
      await expect(big).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(rest).toBeVisible();
      // Also with the keyboard inside the street's own page.
      await size.click();
      await expect(big).toBeVisible();
      await page
        .frameLocator('[data-testid="board-scene-frame"]')
        .locator("body")
        .evaluate(() => window.focus());
      await page.keyboard.press("Escape");
      await expect(rest).toBeVisible();
      await expect(dock).toBeVisible();

      // A 1280×800 tablet less its system bars still has the street; a phone on its side has not.
      await page.setViewportSize({ width: 1280, height: 744 });
      await expect(rest).toBeVisible();
      await expectInReach(page.getByTestId("board-question-Q400-pick"));
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(size).toHaveCount(0);
    } finally {
      await alpha.cleanup();
      await beta.cleanup();
    }
  });

  test("fills the side while nothing needs him", async ({ page }) => {
    test.setTimeout(120_000);
    const idle = await seedIdleChat("board-street-idle-");
    try {
      await idle.client.waitForFinish(idle.agentId, 30_000);
      await openBoard(page, idle);
      await pickGraphics(page, "low", false);
      await expectStreetLive(page);
      await expect(page.getByTestId("board-street-big")).toBeVisible();
      await expect(page.getByTestId("board-idle")).toContainText("Nothing needs you");
      await expect(page.getByTestId("board-clock")).toBeVisible();
      await shoot(page, "street-idle");
    } finally {
      await idle.cleanup();
    }
  });

  test("the 20 s test leaves its result in Settings, and Off takes the street away", async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const seeded = await seedTwoWaitingChats("board-street-test-");
    try {
      await openBoard(page, seeded.alpha);
      await pickGraphics(page, "low", false);
      await expectStreetLive(page);
      await page.getByTestId("board-settings-key").click();
      await page.getByTestId("board-street-test").click();
      await expect(page.getByTestId("board-settings-close")).toHaveCount(0);
      const testing = page.getByText("Testing 20 s", { exact: false });
      await expect(testing).toBeVisible();
      await expect(testing).toHaveCount(0, { timeout: 60_000 });
      await page.getByTestId("board-settings-key").click();
      await expect(page.getByTestId("board-street-run")).toContainText(/20 s run: [\d.]+ fps/);
      await page.getByTestId("board-street-copy").click();
      await expect.poll(() => readClipboard(page)).toMatch(/^Paseo street test \| device: /);
      await page.getByTestId("board-settings-close").click();

      await pickGraphics(page, "off", false);
      await expectNoStreet(page);
      await expect(page.getByTestId("board-dock")).toBeVisible();
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });
});

test.describe("the chat on the wide board", () => {
  test.use({ viewport: SIDEWAYS });

  test("opens its picture, files and changes in place, and takes a message", async ({ page }) => {
    test.setTimeout(240_000);
    const round = await seedChatRound("board-side-");
    try {
      const { login, invoices } = round;
      await openBoard(page, round.idle);
      const panel = await focusChat(page, login, false);
      await expect(panel.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });

      // A picture lets go of the keyboard, and the question can be answered while it shows.
      await panel.getByTestId("board-ask-Q902").click();
      const typing = panel.getByTestId("board-question-Q902-text");
      await typing.focus();
      await expect(typing).toBeFocused();
      const pictureButton = panel.getByRole("button", { name: PICTURE_ALT }).first();
      // A finger leaves the cursor where it is; a mouse click takes it away by itself.
      await pictureButton.evaluate((element: HTMLElement) => element.click());
      const picture = page.getByTestId("attachment-lightbox-canvas");
      await expect(picture).toBeVisible();
      await expect(typing).not.toBeFocused();
      await expectInside(picture, panel);
      await typing.fill("12 letters");
      await panel.getByTestId("board-question-Q902-set").click();
      await expect(panel.getByTestId("board-question-Q901")).toBeVisible();
      await expect(picture).toBeVisible();
      await shoot(page, "chat-picture");
      // With a mouse the picture's keys show only while it is over the picture.
      await picture.hover();
      await page.getByTestId("attachment-lightbox-close").click();
      await expect(picture).toHaveCount(0);

      // So do a linked file and the code changes, with the ask still under them.
      const detail = panel.getByTestId("board-chat-detail");
      const back = panel.getByTestId("board-chat-detail-back");
      await panel.getByText("notes.md", { exact: true }).first().click();
      await expect(detail).toContainText("The email field takes one address.", { timeout: 30_000 });
      await expect(panel.getByTestId("board-question-Q901")).toBeVisible();
      await back.click();
      await expect(detail).toHaveCount(0);
      await panel.getByTestId("board-chat-changes").click({ timeout: 30_000 });
      await expect(detail.getByLabel(/^notes\.md, \+1/).first()).toBeVisible({ timeout: 30_000 });
      await shoot(page, "chat-changes");
      await back.click();

      // The whole height for the chat, and back to the ask.
      await panel.getByTestId("board-dock-read-chat").click();
      await shoot(page, "chat-read");
      await expect(panel.getByTestId("board-dock-read")).toContainText("Button color");
      await expect(panel.getByTestId("board-question-Q901")).toHaveCount(0);
      await panel.getByTestId("board-dock-answer").click();
      await expect(panel.getByTestId("board-question-Q901")).toBeVisible();

      // A message in the chat's own composer answers it. The chat stays, unread, until Mark read.
      const second = await openRow(page, invoices);
      await expect(second.getByRole("textbox", { name: "Message agent..." })).toHaveCount(0);
      await second.getByTestId("board-dock-write").click();
      await shoot(page, "chat-message");
      await expect(second.getByTestId("board-dock-message")).toContainText("The ask stays open.");
      const composer = second.getByRole("textbox", { name: "Message agent..." });
      await composer.fill("Q911 60 days");
      await composer.press("Enter");
      await expect(
        second.getByTestId("user-message").filter({ hasText: "Q911 60 days" }),
      ).toBeVisible({ timeout: 30_000 });
      const markRead = second.getByTestId("board-held-mark-read");
      await expect(markRead).toBeVisible({ timeout: 30_000 });
      await shoot(page, "chat-held");
      await markRead.click();
      await expect(second).toHaveCount(0);

      // Back to the first chat: his answer is where he left it.
      const first = await openRow(page, login);
      await expect(first.getByTestId("board-ask-Q902")).toContainText("✓");
    } finally {
      await cleanChatRound(round);
    }
  });

  test("a question answered elsewhere while he types keeps its box and his words", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const round = await seedChatRound("board-closed-");
    try {
      const { login } = round;
      await openBoard(page, round.idle);
      const panel = await focusChat(page, login, false);
      await panel.getByTestId("board-ask-Q902").click();
      const box = panel.getByTestId("board-question-Q902-text");
      await box.click();
      await box.pressSequentially("12 let");
      await login.client.sendAgentMessage(login.agentId, "Q901 yes\nQ902 8 letters");
      await expect(panel.getByTestId("board-question-Q902-closed")).toContainText(
        "Your words were not sent.",
        { timeout: 30_000 },
      );
      await expect(panel.getByTestId("board-ask-Q901")).toHaveCount(0);
      // The cursor never left: the next keys land in the same box.
      await expect(box).toBeFocused();
      await page.keyboard.type("ters");
      await expect(box).toHaveValue("12 letters");
      await shoot(page, "chat-closed-kept");
      await panel.getByTestId("board-question-Q902-copy").click();
      await expect(panel.getByTestId("board-question-Q902-copy")).toContainText("Copied");
      await panel.getByTestId("board-question-Q902-close").click();
      await expect(box).toHaveCount(0);
      await expect(panel.getByTestId("user-message").last()).toContainText("Q902 8 letters");
    } finally {
      await cleanChatRound(round);
    }
  });

  test("a chat SEND did not reach says so, and the next SEND takes the same answers", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await refuseNextAgentMessage(page, "The disk is full");
    const round = await seedChatRound("board-refused-");
    try {
      const { login } = round;
      await openBoard(page, round.idle);
      const panel = await focusChat(page, login, false);
      await page.getByTestId("board-all-picks").click();
      await expect(panel.getByTestId("board-question-Q901-answered")).toBeVisible();
      await page.getByTestId("board-send").click();
      const note = page.getByTestId(`board-not-sent-${login.workspaceId}`);
      await expect(note).toContainText("Not sent. Nothing is lost", { timeout: 30_000 });
      await expect(note).toContainText("The disk is full");
      await expect(panel.getByTestId("board-question-Q902-answered")).toBeVisible();
      await expect(page.getByTestId("board-send-review")).toContainText("2 answers");
      await expect(rowOf(page, login)).toContainText("Not sent");
      await shoot(page, "chat-refused");
      await page.getByTestId("board-send").click();
      await expect(note).toHaveCount(0);
      await expect(rowOf(page, login)).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await cleanChatRound(round);
    }
  });

  test("Full chat opens the whole chat, and its Board key comes back to the same place", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const round = await seedChatRound("board-full-");
    try {
      await openBoard(page, round.idle);
      const panel = await openRow(page, round.invoices);
      await panel.getByTestId("board-dock-write").click();
      await panel.getByRole("textbox", { name: "Message agent..." }).fill("half a message");
      await panel.getByTestId("board-chat-full").click();
      await expect(page.getByTestId("board-screen")).toHaveCount(0);
      await expect(
        page.getByTestId("user-message").filter({ hasText: "Plan Invoices.", visible: true }),
      ).toBeVisible({ timeout: 30_000 });
      const back = page.getByTestId("workspace-back-to-board").filter({ visible: true });
      await expect(back).toBeVisible();
      await shoot(page, "chat-full-back-to-board");
      await back.click();

      await expect(panel.getByTestId("user-message").first()).toContainText("Plan Invoices.", {
        timeout: 30_000,
      });
      await expect(panel.getByRole("textbox", { name: "Message agent..." })).toHaveText(
        "half a message",
      );

      // Reached any other way, the chat offers no way back: the board did not send him there.
      await openAgentRoute(page, round.invoices);
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("workspace-back-to-board")).toHaveCount(0);
    } finally {
      await cleanChatRound(round);
    }
  });
});
