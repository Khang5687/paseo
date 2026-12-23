import type { Locator } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { refuseNextAgentMessage } from "../support/helpers/agent-message-gate";
import { createSmallAssistantPng } from "../support/helpers/assistant-images";
import { expect, test, type Page } from "../support/fixtures";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { readReplicaCache } from "../support/helpers/replica-cache-storage";
import { getServerId } from "../support/helpers/server-id";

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

/** A key inside a key is invalid HTML. React says so in development builds only; the page always can. */
async function expectNoKeyInKey(page: Page): Promise<void> {
  await expect(page.getByTestId("board-screen").locator("button button")).toHaveCount(0);
}

/** Brings a chat into the big area: it is there already, or its Next up row focuses it. */
async function focusChat(page: Page, chat: MockAgentWorkspace, tap: boolean): Promise<Locator> {
  const big = page.getByTestId(`board-chat-${chat.workspaceId}`);
  const row = page.getByTestId(`board-next-${chat.workspaceId}`);
  await expect(big.or(row)).toBeVisible({ timeout: 30_000 });
  if (!(await big.isVisible())) await press(row, tap);
  await expect(big).toBeVisible();
  await expectNoKeyInKey(page);
  return big;
}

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
  const legend = page.getByTestId("board-send-review");
  await expect(legend).toContainText("2 answers");
  await expect(legend).toContainText("2 projects");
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
  await expect(legend).toHaveCount(0);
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

// The same with a second command, and the agent's reason not to run it.
const TWO_COMMANDS_REPLY = [
  "C2: clears the old cache",
  "```bash",
  "echo cleared",
  "```",
  "Skip C2 if: the cache is new",
  "",
  TODO_REPLY.replace("- **Me:**", "- **You:** run C2 (clears the old cache);\n- **Me:**"),
].join("\n");

/** A chat that waits on nothing. */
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
  await boardButton(page).click();
  await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
}

/** The Board button in the sidebar's bottom bar: the phone's pill or the desktop footer. */
function boardButton(page: Page): Locator {
  return page.locator('[data-testid="sidebar-board"]:visible');
}

async function openBoardOnPhone(page: Page, from: MockAgentWorkspace): Promise<void> {
  await openAgentRoute(page, from);
  // The menu button works once the chat has loaded; a tap during the spinner is lost.
  await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Open menu", exact: true }).tap();
  await boardButton(page).tap();
  await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
}

/** The street (docs/control-board.md, "The street"). Auto leaves it off on a runner's software GPU. */
async function pickGraphics(page: Page, level: "low" | "off", tap: boolean): Promise<void> {
  await press(page.getByTestId("board-settings-key"), tap);
  await press(page.getByTestId(`board-settings-graphics-${level}`), tap);
  await press(page.getByTestId("board-settings-close"), tap);
}

async function expectStreetLive(page: Page): Promise<void> {
  await expect(page.getByTestId("board-scene-view")).toHaveCSS("opacity", "1", {
    timeout: 60_000,
  });
}

async function expectNoStreet(page: Page): Promise<void> {
  await expect(page.getByTestId("board-scene")).toHaveCount(0);
  await expect(page.getByTestId("board-scene-view")).toHaveCount(0);
  await expect(page.getByTestId("board-street-size")).toHaveCount(0);
}

function readClipboard(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

/** What the page says when he taps a person. Where they stand on the canvas is the street's own. */
async function tapPerson(page: Page, chat: MockAgentWorkspace): Promise<void> {
  const id = `${getServerId()}:${chat.workspaceId}`;
  await page
    .frameLocator('[data-testid="board-scene-frame"]')
    .locator("body")
    .evaluate((_, person) => {
      window.parent.postMessage({ type: "tap", target: "chat", id: person }, "*");
    }, id);
}

/** A waiting chat with ❓ questions, settled before the next one so the queue order is fixed. */
async function seedAsking(
  prefix: string,
  title: string,
  cards: { label: string; title: string; pick: string }[],
): Promise<MockAgentWorkspace> {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title,
    initialPrompt: `Plan ${title}.`,
    featureValues: { mockAssistantResponses: [questionsReply(cards), "Thanks."] },
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

const FINISHED_REPLY = [
  "Done: yes",
  "",
  "The report is written to docs/report.md.",
  "Every check passed: typecheck, lint, the unit tests.",
  "The shots are in the briefs folder.",
  "The last line only shows when the reply is open.",
].join("\n");

async function seedFinished(prefix: string, title: string, reply: string) {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title,
    initialPrompt: `Finish ${title}.`,
    featureValues: { mockAssistantResponses: [reply, "Noted."] },
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

/** A chat that waits on a permission box. */
async function seedPermission(prefix: string): Promise<MockAgentWorkspace> {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Permission chat",
    initialPrompt: "Emit a synthetic permission with long options.",
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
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

async function expectWaitingCards(
  page: Page,
  { alpha, beta }: Seeded,
  permission: MockAgentWorkspace,
): Promise<void> {
  const alphaBig = await focusChat(page, alpha, false);
  await expect.soft(alphaBig.getByTestId("board-question-Q400")).toBeVisible();
  const betaBig = await focusChat(page, beta, false);
  await expect.soft(betaBig.getByTestId("board-question-Q500")).toBeVisible();
  const permissionBig = await focusChat(page, permission, false);
  await expect.soft(permissionBig.getByTestId("permission-request-question")).toBeVisible();
}

function seedFailed(prefix: string): Promise<MockAgentWorkspace> {
  return seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Broken chat",
    initialPrompt: "Emit a synthetic turn failure.",
  });
}

async function takeEveryPick(page: Page, chat: MockAgentWorkspace, labels: string[]) {
  const big = page.getByTestId(`board-chat-${chat.workspaceId}`);
  for (const label of labels) {
    await big.getByTestId(`board-question-${label}-pick`).click();
    await expect(big.getByTestId(`board-question-${label}-answered`)).toBeVisible();
  }
}

test.describe("iPad landscape", () => {
  test.use({ viewport: { width: 1180, height: 820 } });

  test("a to-do with a command runs or is skipped from the board and ticks off", async ({
    page,
  }) => {
    const idle = await seedIdleChat("board-todo-");
    const chat = await seedMockAgentWorkspace({
      repoPrefix: "board-todo-chat-",
      title: "Demo page",
      initialPrompt: "Build the demo page.",
      featureValues: { mockAssistantResponses: [TWO_COMMANDS_REPLY, "Noted.", "Noted."] },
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

      // Skip with the agent's own reason, in the row.
      await todos.getByTestId(/^board-todo-skip-t/).click();
      const skip = todos.getByTestId("board-todo-skip-panel");
      await expect(skip).toContainText("Skip C2?");
      await page.screenshot({ path: test.info().outputPath("board-skip.png") });
      await skip.getByRole("button", { name: "the cache is new", exact: true }).click();
      await expect(todos).not.toContainText("run C2 (clears the old cache)", { timeout: 30_000 });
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

  test("the owner's round: ten answers, one command, two results, one project", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const seeded: MockAgentWorkspace[] = [];
    try {
      const one = await seedAsking("board-loop-one-", "Site copy", [
        { label: "Q701", title: "Hero line", pick: "short" },
        { label: "Q702", title: "Colors", pick: "blue" },
        { label: "Q703", title: "Fonts", pick: "serif" },
        { label: "Q704", title: "Footer", pick: "plain" },
      ]);
      seeded.push(one);
      const two = await seedAsking("board-loop-two-", "App menu", [
        { label: "Q711", title: "Order", pick: "by use" },
        { label: "Q712", title: "Icons", pick: "outline" },
        { label: "Q713", title: "Labels", pick: "short" },
      ]);
      seeded.push(two);
      const three = await seedAsking("board-loop-three-", "Docs", [
        { label: "Q721", title: "Tone", pick: "plain" },
        { label: "Q722", title: "Length", pick: "short" },
        { label: "Q723", title: "Pictures", pick: "yes" },
      ]);
      seeded.push(three);
      const command = await seedMockAgentWorkspace({
        repoPrefix: "board-loop-cmd-",
        title: "Demo page",
        initialPrompt: "Build the demo page.",
        featureValues: { mockAssistantResponses: [TODO_REPLY, "Noted.", "Noted."] },
      });
      seeded.push(command);
      await command.client.waitForFinish(command.agentId, 30_000);
      const report = await seedFinished("board-loop-report-", "Report", FINISHED_REPLY);
      seeded.push(report);
      const build = await seedFinished("board-loop-build-", "Build", "Done: yes\n\nBuilt.");
      seeded.push(build);
      const broken = await seedFailed("board-loop-broken-");
      seeded.push(broken);

      await openBoard(page, one);
      const catchUp = page.getByTestId("board-catch-up").first();
      // The line reads as one sentence; each count is its own key.
      await expect(catchUp).toHaveAttribute("aria-label", "4 waiting · 2 finished · 1 failed", {
        timeout: 30_000,
      });
      await expect(page.getByTestId("board-count-ready")).toContainText("3");

      // Ten questions across three chats; Next chat walks only chats with something open.
      await expect(page.getByTestId(`board-chat-${one.workspaceId}`)).toBeVisible();
      await takeEveryPick(page, one, ["Q701", "Q702", "Q703", "Q704"]);
      await page.getByTestId("board-next-chat").click();
      await expect(page.getByTestId(`board-chat-${two.workspaceId}`)).toBeVisible();
      await takeEveryPick(page, two, ["Q711", "Q713"]);
      const twoBig = page.getByTestId(`board-chat-${two.workspaceId}`);
      await twoBig.getByTestId("board-question-Q712-text").fill("filled, not outline");
      await twoBig.getByTestId("board-question-Q712-set").click();
      await page.getByTestId("board-next-chat").click();
      await expect(page.getByTestId(`board-chat-${three.workspaceId}`)).toBeVisible();
      await takeEveryPick(page, three, ["Q721", "Q722", "Q723"]);
      const legend = page.getByTestId("board-send-review");
      await expect(legend).toContainText("10 answers");
      await expect(legend).toContainText("3 projects");

      // The last chat waits only on a command: its Run key is big, and it runs in the big area.
      await page.getByTestId("board-next-chat").click();
      await expect(page.getByTestId(`board-chat-${command.workspaceId}`)).toBeVisible();
      await page.getByTestId("board-big-run-C1").click();
      const runView = page.getByTestId(/^board-todo-run-view-/);
      await expect(runView).toBeVisible();
      await runView.getByTestId("code-run-confirm").click();
      await expect(runView).toHaveCount(0, { timeout: 30_000 });

      // With the command gone, every waiting chat is answered: the board says so.
      await expect(page.getByTestId("board-all-answered")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("board-next-chat")).toBeDisabled();

      // Read every answer once more: take one out, change it back from its card.
      await legend.click();
      const review = page.getByTestId("board-review");
      await expect(review).toBeVisible();
      await expect(review.getByTestId(`board-review-chat-${one.workspaceId}`)).toBeVisible();
      await expect(review.getByTestId(`board-review-chat-${two.workspaceId}`)).toBeVisible();
      await expect(review.getByTestId(`board-review-chat-${three.workspaceId}`)).toBeVisible();
      await expect(review.getByTestId("board-review-Q712")).toContainText("filled, not outline");
      await review.getByTestId("board-review-Q704-take-out").click();
      await expect(review.getByTestId("board-review-Q704")).toHaveCount(0);
      await expect(legend).toContainText("9 answers");
      await review.getByTestId("board-review-Q703-change").click();
      const oneBig = page.getByTestId(`board-chat-${one.workspaceId}`);
      await expect(oneBig).toBeVisible();
      await oneBig.getByTestId("board-question-Q704-pick").click();
      await expect(legend).toContainText("10 answers");

      // READY: the failed chat first, then the finished ones.
      await page.getByTestId("board-count-ready").click();
      const ready = page.getByTestId("board-ready-view");
      await expect(ready).toBeVisible();
      await expect(ready.getByTestId(`board-ready-error-${broken.workspaceId}`)).toContainText(
        "Requested mock provider failure",
      );
      await expect(ready.locator('[data-testid^="board-ready-open-"]').first()).toHaveAttribute(
        "data-testid",
        `board-ready-open-${broken.workspaceId}`,
      );
      // Reading a reply, opened in full, clears nothing.
      const reportText = ready.getByTestId(`board-ready-text-${report.workspaceId}`);
      await expect(reportText).toContainText("The report is written", { timeout: 30_000 });
      await ready.getByTestId(`board-ready-reply-${report.workspaceId}`).click();
      await expect(reportText).toContainText("The last line only shows when the reply is open.");
      await expect(ready.getByTestId(`board-ready-${report.workspaceId}`)).toBeVisible();
      // Reply to one: it goes with SEND.
      await ready.getByTestId(`board-ready-reply-key-${report.workspaceId}`).click();
      await ready
        .getByTestId(`board-ready-reply-text-${report.workspaceId}`)
        .fill("Thanks, ship the report.");
      await expect(legend).toContainText("11 answers");
      await expect(legend).toContainText("4 projects");

      // The other result is read in its chat, on the board; READY is still open behind it, and
      // only Mark read clears the row.
      await ready.getByTestId(`board-ready-open-${build.workspaceId}`).click();
      const side = page.getByTestId("board-chat-side");
      await expect(side.getByTestId("user-message")).toContainText("Finish Build.", {
        timeout: 30_000,
      });
      await expect(page.getByTestId(`board-held-${build.workspaceId}`)).toBeVisible();
      await side.getByTestId("board-chat-close").click();
      await expect(ready).toBeVisible();
      await expect(ready.getByTestId(`board-ready-${build.workspaceId}`)).toBeVisible();
      await ready.getByTestId(`board-ready-mark-read-${build.workspaceId}`).click();
      await expect(ready.getByTestId(`board-ready-${build.workspaceId}`)).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(page.getByTestId(`board-ready-reply-text-${report.workspaceId}`)).toHaveValue(
        "Thanks, ship the report.",
      );

      // Look into one project, then its project page; Back keeps the board where it was.
      await page.getByTestId("board-view-close").click();
      await expect(oneBig).toBeVisible();
      await page.getByTestId("board-crumb-project").click();
      const project = page.getByTestId("board-project");
      await expect(project).toBeVisible();
      await expect(project.getByTestId(`board-project-chat-${one.workspaceId}`)).toBeVisible();
      await expect(project.getByTestId(`board-project-chat-${two.workspaceId}`)).toHaveCount(0);
      await project.getByTestId("board-project-page").click();
      await expect(page.getByTestId("project-page-screen")).toBeVisible({ timeout: 30_000 });
      await page.goBack();
      await expect(page.getByTestId("board-project")).toBeVisible({ timeout: 30_000 });
      await page.getByTestId("board-view-close").click();
      await expect(oneBig).toBeVisible();
      await expect(oneBig.getByTestId("board-question-Q704-answered")).toBeVisible();

      // One SEND: ten answers to three chats and the reply to the report.
      await page.getByTestId("board-send").click();
      for (const chat of [one, two, three]) {
        await expect(page.getByTestId(`board-chat-${chat.workspaceId}`)).toHaveCount(0, {
          timeout: 30_000,
        });
        await expect(page.getByTestId(`board-next-${chat.workspaceId}`)).toHaveCount(0);
      }
      await expect(legend).toHaveCount(0);

      await openAgentRoute(page, report);
      await expect(
        page.getByTestId("user-message").filter({ hasText: "Thanks, ship the report." }),
      ).toBeVisible({ timeout: 30_000 });
      await openAgentRoute(page, two);
      await expect(page.getByTestId("user-message").filter({ hasText: "Q712" })).toContainText(
        "filled, not outline",
        { timeout: 30_000 },
      );
    } finally {
      for (const chat of seeded.toReversed()) await chat.cleanup();
    }
  });

  test("the street opens a tapped person's question, makes room, and Off takes it away", async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const seeded = await seedTwoWaitingChats("board-street-");
    try {
      await openBoard(page, seeded.alpha);
      await expect(page.getByTestId(`board-next-${seeded.beta.workspaceId}`)).toBeVisible({
        timeout: 30_000,
      });
      // Auto on a software GPU: today's board.
      await expectNoStreet(page);

      await pickGraphics(page, "low", false);
      await expectStreetLive(page);
      await expect(page.getByTestId("board-scene")).toHaveAttribute("aria-label", /\b2\b/);
      // The street gave the question the room its keys need.
      const alphaKeys = page.getByTestId("board-question-Q400-pick");
      await expect(alphaKeys).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath("board-street-question.png") });
      // A 1280×800 tablet less its system bars, the least height a tablet on its side gives.
      await page.setViewportSize({ width: 1280, height: 744 });
      await expect(alphaKeys).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath("board-street-question-low.png") });
      // A phone on its side has no room for both: the question keeps it.
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(page.getByTestId("board-street-size")).toHaveCount(0);
      await page.setViewportSize({ width: 1280, height: 744 });
      await expect(page.getByTestId("board-street-size")).toBeVisible();
      await expect(alphaKeys).toBeInViewport({ ratio: 1 });
      // His own size wins over that, but not over the round's own shrink below.
      await page.getByTestId("board-street-size").click();
      await expect(page.getByTestId("board-street-half")).toBeVisible();
      await expect(alphaKeys).not.toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath("board-street-half.png") });
      await page.setViewportSize({ width: 1180, height: 820 });
      await expect(alphaKeys).not.toBeInViewport({ ratio: 1 });

      await tapPerson(page, seeded.beta);
      await expect(page.getByTestId(`board-chat-${seeded.beta.workspaceId}`)).toBeVisible();

      // The first answer of a round makes room; the size he then picks himself stays.
      await takeEveryPick(page, seeded.beta, ["Q500"]);
      await expect(page.getByTestId("board-street-small")).toBeVisible();
      await page.getByTestId("board-street-size").click();
      await expect(page.getByTestId("board-street-half")).toBeVisible();
      await page.getByTestId("board-street-size").click();
      await expect(page.getByTestId("board-street-full")).toBeVisible();
      await expect(page.getByTestId("board-big")).toBeHidden();
      // From the full street a tap comes back down to the question.
      await tapPerson(page, seeded.alpha);
      await expect(page.getByTestId(`board-chat-${seeded.alpha.workspaceId}`)).toBeVisible();
      await expect(page.getByTestId("board-street-half")).toBeVisible();

      // The 20 s test runs on the street and leaves its result in Settings.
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
      await expect(page.getByTestId(`board-chat-${seeded.alpha.workspaceId}`)).toBeVisible();
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });

  test("Escape leaves the full street, and a phone on its side shows the whole question", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const seeded = await seedTwoWaitingChats("board-street-small-");
    try {
      await openBoard(page, seeded.alpha);
      await pickGraphics(page, "low", false);
      await expectStreetLive(page);
      const alphaKeys = page.getByTestId("board-question-Q400-pick");
      // The street starts small where the question's text is taller, so one press may give half.
      const half = page.getByTestId("board-street-half");
      await expect(async () => {
        if (!(await half.isVisible())) await page.getByTestId("board-street-size").click();
        await expect(half).toBeVisible({ timeout: 3_000 });
      }).toPass();
      await page.getByTestId("board-street-size").click();
      await expect(page.getByTestId("board-street-full")).toBeVisible();
      // Escape closes the settings first and leaves the street full under them.
      await page.getByTestId("board-settings-key").click();
      await expect(page.getByTestId("board-settings")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("board-settings")).toHaveCount(0);
      await expect(page.getByTestId("board-street-full")).toBeVisible();
      // Then it goes to the size before, also with the keyboard inside the street's own page.
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("board-street-half")).toBeVisible();
      await page.getByTestId("board-street-size").click();
      await page.getByTestId("board-scene-frame").click({ position: { x: 20, y: 20 } });
      await expect(page.getByTestId("board-street-full")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("board-street-half")).toBeVisible();
      await expect(page.getByTestId("board-big")).toBeVisible();
      // The question keeps a phone's whole side, down to the least height its bars leave, and the
      // side lists are further down the page.
      for (const size of [
        { width: 844, height: 390 },
        { width: 844, height: 345 },
        { width: 667, height: 375 },
      ]) {
        await page.setViewportSize(size);
        await expect(page.getByTestId("board-street-size")).toHaveCount(0);
        const low = [
          alphaKeys,
          page.getByTestId("board-next-chat"),
          page.getByTestId("board-send"),
        ];
        for (const key of low) await expect(key).toBeInViewport({ ratio: 1 });
        await expect(page.getByTestId("board-count-need-you")).not.toBeInViewport();
        await page.screenshot({
          path: test.info().outputPath(`board-low-${size.width}x${size.height}.png`),
        });
      }
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
    }
  });

  test("the footer's Board button opens the board and one SEND answers two chats", async ({
    page,
  }) => {
    const seeded = await seedTwoWaitingChats("board-desktop-");
    try {
      await openAgentRoute(page, seeded.alpha);
      await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("sidebar-project-rail-board")).toHaveCount(0);
      await boardButton(page).click();
      await answerAndSend(page, seeded, false, "board-wide");
      await expectOwnAnswersOnly(page, seeded);
    } finally {
      await seeded.alpha.cleanup();
      await seeded.beta.cleanup();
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

// The chat beside its question (docs/control-board.md): Open keeps the owner on the board, with the
// app's own conversation next to the cards.

const PICTURE_ALT = "Login page picture";

interface ChatRound {
  idle: MockAgentWorkspace;
  /** Two questions, a picture, a file link and a code change. */
  login: MockAgentWorkspace;
  /** One question. */
  invoices: MockAgentWorkspace;
}

async function seedChatRound(prefix: string): Promise<ChatRound> {
  const idle = await seedIdleChat(prefix);
  await idle.client.waitForFinish(idle.agentId, 30_000);
  const login = await seedMockAgentWorkspace({
    repoPrefix: `${prefix}login-`,
    // On its base branch a checkout counts its changes against the remote; ignore that remote's files.
    repo: { withRemote: true, files: [{ path: ".gitignore", content: "/remote.git/\n" }] },
    title: "Login page",
    initialPrompt: "Build the login page.",
    featureValues: {
      mockAssistantResponses: [
        [
          "The login page is built. The form checks the email while you type.",
          "",
          `![${PICTURE_ALT}](login.png)`,
          "",
          "What each field does is in [notes.md](notes.md).",
          "",
          questionsReply([
            { label: "Q901", title: "Button color", pick: "blue" },
            { label: "Q902", title: "Password rule", pick: "8 letters" },
          ]),
        ].join("\n"),
        "Thanks.",
      ],
    },
  });
  await createSmallAssistantPng(
    { repoPath: login.cwd },
    { alt: PICTURE_ALT, fileName: "login.png", width: 320, height: 200 },
  );
  await writeFile(path.join(login.cwd, "notes.md"), "The email field takes one address.\n");
  await login.client.waitForFinish(login.agentId, 30_000);
  await login.client.checkoutRefresh(login.cwd);
  const invoices = await seedAsking(`${prefix}invoices-`, "Invoices", [
    { label: "Q911", title: "Due date", pick: "30 days" },
  ]);
  return { idle, login, invoices };
}

async function cleanChatRound({ idle, login, invoices }: ChatRound): Promise<void> {
  await invoices.cleanup();
  await login.cleanup();
  await idle.cleanup();
}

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

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Expected the element to have a box");
  return box;
}

async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  const [a, b] = [await boxOf(inner), await boxOf(outer)];
  expect(a.x).toBeGreaterThanOrEqual(b.x - 1);
  expect(a.y).toBeGreaterThanOrEqual(b.y - 1);
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width + 1);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 1);
}

function shootTo(page: Page, name: string) {
  return page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test.describe("the chat beside its question, iPad on its side", () => {
  test.use({ viewport: { width: 1180, height: 820 } });

  test("read, answer, move on and close without leaving the round", async ({ page }) => {
    test.setTimeout(240_000);
    const round = await seedChatRound("board-side-");
    try {
      const { login, invoices } = round;
      await openBoard(page, round.idle);
      const side = await openChatSide(page, login, false);
      const loginBig = page.getByTestId(`board-chat-${login.workspaceId}`);
      await expect(loginBig.getByTestId("board-open-chat")).toHaveCount(0);
      await expect(page.getByTestId("board-counts-line")).toBeVisible();
      const [question, chat] = [await boxOf(loginBig), await boxOf(side)];
      expect(question.x + question.width).toBeLessThan(chat.x);
      expect(chat.width).toBeGreaterThan(question.width);
      await shootTo(page, "side-1180x820-open");

      // The note beside Next chat keeps its words whole, on a line of its own when it has to.
      const note = page.getByText(/^\d+ other chats? waiting$/);
      expect((await boxOf(note)).height).toBeLessThan(24);

      // A picture opens inside the chat's half and lets go of the keyboard; the question can be
      // answered while it shows.
      const typing = loginBig.getByTestId("board-question-Q902-text");
      await typing.focus();
      await expect(typing).toBeFocused();
      const pictureButton = side.getByRole("button", { name: PICTURE_ALT }).first();
      // A finger leaves the cursor where it is; a mouse click takes it away by itself.
      await pictureButton.evaluate((element: HTMLElement) => element.click());
      const picture = page.getByTestId("attachment-lightbox-canvas");
      await expect(picture).toBeVisible();
      await expect(typing).not.toBeFocused();
      await expectInside(picture, side);
      await loginBig.getByTestId("board-question-Q902-text").fill("12 letters");
      await loginBig.getByTestId("board-question-Q901-pick").click();
      await expect(loginBig.getByTestId("board-question-Q901-answered")).toBeVisible();
      await expect(picture).toBeVisible();
      await shootTo(page, "side-1180x820-picture");
      // With a mouse the picture's keys show only while it is over the picture.
      await picture.hover();
      await page.getByTestId("attachment-lightbox-close").click();
      await expect(picture).toHaveCount(0);

      // So do a linked file and the code changes.
      const detail = side.getByTestId("board-chat-detail");
      await side.getByText("notes.md", { exact: true }).first().click();
      await expect(detail).toContainText("The email field takes one address.", { timeout: 30_000 });
      await expect(loginBig).toBeVisible();
      await side.getByTestId("board-chat-detail-back").click();
      await expect(detail).toHaveCount(0);
      await side.getByTestId("board-chat-changes").click({ timeout: 30_000 });
      await expect(detail.getByLabel(/^notes\.md, \+1/).first()).toBeVisible({ timeout: 30_000 });
      await shootTo(page, "side-1180x820-changes");
      await side.getByTestId("board-chat-detail-back").click();

      // Next chat takes both sides along.
      await page.getByTestId("board-next-chat").click();
      await expect(page.getByTestId(`board-chat-${invoices.workspaceId}`)).toBeVisible();
      await expectInvoicesChat(side);

      // Its own composer answers it. The chat stays, unread, until Mark read.
      const composer = side.getByRole("textbox", { name: "Message agent..." });
      await composer.fill("Q911 60 days");
      await composer.press("Enter");
      await expect(
        side.getByTestId("user-message").filter({ hasText: "Q911 60 days" }),
      ).toBeVisible({ timeout: 30_000 });
      const held = page.getByTestId(`board-held-${invoices.workspaceId}`);
      await expect(held).toContainText("This chat finished.", { timeout: 30_000 });
      await expectInvoicesChat(side);
      await shootTo(page, "side-1180x820-held");
      await held.getByTestId("board-held-mark-read").click();
      await expect(held).toContainText("This chat waits on nothing.", { timeout: 30_000 });

      // Back to the first chat: both answers are where he left them, and Close keeps the round.
      await page.getByTestId("board-next-chat").click();
      await expect(loginBig.getByTestId("board-question-Q902-answered")).toContainText(
        "12 letters",
      );
      await side.getByTestId("board-chat-close").click();
      await expect(side).toHaveCount(0);
      await expect(loginBig.getByTestId("board-question-Q901-answered")).toBeVisible();
      await expect(loginBig.getByTestId("board-open-chat")).toBeVisible();
      await expect(page.getByTestId("board-counts-line")).toHaveCount(0);

      // One SEND, with the chat open again: its own message shows there, and it leaves the round.
      await loginBig.getByTestId("board-open-chat").click();
      await expect(side).toBeVisible();
      await expect(page.getByTestId("board-send-review")).toContainText("2 answers");
      await page.getByTestId("board-send").click();
      await expect(loginBig).toHaveCount(0, { timeout: 30_000 });
      await openAgentRoute(page, login);
      const sent = page.getByTestId("user-message").filter({ hasText: "Q901" });
      await expect(sent).toContainText("Q901 (Button color) yes: blue", { timeout: 30_000 });
      await expect(sent).toContainText("12 letters");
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
      const side = await openChatSide(page, login, false);
      const big = page.getByTestId(`board-chat-${login.workspaceId}`);
      const box = big.getByTestId("board-question-Q902-text");
      await box.click();
      await box.pressSequentially("12 let");
      await login.client.sendAgentMessage(login.agentId, "Q901 yes\nQ902 8 letters");
      await expect(big.getByTestId("board-question-Q902-closed")).toContainText(
        "Your words were not sent.",
        { timeout: 30_000 },
      );
      await expect(big.getByTestId("board-question-Q901")).toHaveCount(0);
      // The cursor never left: the next keys land in the same box, and nothing in the chat.
      await expect(box).toBeFocused();
      await page.keyboard.type("ters");
      await expect(box).toHaveValue("12 letters");
      await expect(side.getByRole("textbox", { name: "Message agent..." })).toHaveText("");
      await shootTo(page, "closed-1180x820-kept");
      await big.getByTestId("board-question-Q902-copy").click();
      await expect(big.getByTestId("board-question-Q902-copy")).toContainText("Copied");
      await big.getByTestId("board-question-Q902-close").click();
      await expect(big).toHaveCount(0);
      await expect(page.getByTestId(`board-held-${login.workspaceId}`)).toBeVisible();
    } finally {
      await cleanChatRound(round);
    }
  });

  test("a chat SEND did not reach says so on its card, and the next SEND takes the same answers", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await refuseNextAgentMessage(page, "The disk is full");
    const round = await seedChatRound("board-refused-");
    try {
      const { login } = round;
      await openBoard(page, round.idle);
      const big = await focusChat(page, login, false);
      await page.getByTestId("board-all-picks").click();
      await expect(big.getByTestId("board-question-Q901-answered")).toBeVisible();
      await expect(big.getByTestId("board-question-Q902-answered")).toBeVisible();
      await page.getByTestId("board-send").click();
      const note = page.getByTestId(`board-not-sent-${login.workspaceId}`);
      await expect(note).toContainText("Not sent. Nothing is lost", { timeout: 30_000 });
      await expect(note).toContainText("The disk is full");
      await expect(big.getByTestId("board-question-Q902-answered")).toBeVisible();
      await expect(page.getByTestId("board-send-review")).toContainText("2 answers");
      // Answered, chat closed, another chat waits: the note beside the keys keeps its words whole.
      const others = page.getByText("1 other chat waiting", { exact: true });
      expect((await boxOf(others)).height).toBeLessThan(24);
      await shootTo(page, "refused-1180x820");
      await page.getByTestId("board-send").click();
      await expect(note).toHaveCount(0);
      await expect(big).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await cleanChatRound(round);
    }
  });

  test("Full chat opens the whole chat, and its Board key comes back to the same round", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const round = await seedChatRound("board-full-");
    try {
      await openBoard(page, round.idle);
      const side = await openChatSide(page, round.invoices, false);
      await side.getByRole("textbox", { name: "Message agent..." }).fill("half a message");
      await side.getByTestId("board-chat-full").click();
      await expect(page.getByTestId("board-screen")).toHaveCount(0);
      await expect(
        page.getByTestId("user-message").filter({ hasText: "Plan Invoices.", visible: true }),
      ).toBeVisible({ timeout: 30_000 });
      const back = page.getByTestId("workspace-back-to-board").filter({ visible: true });
      await expect(back).toBeVisible();
      await shootTo(page, "full-1180x820-back-to-board");
      await back.click();

      await expectInvoicesChat(side);
      await expect(page.getByTestId(`board-chat-${round.invoices.workspaceId}`)).toBeVisible();
      await expect(side.getByRole("textbox", { name: "Message agent..." })).toHaveText(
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

test.describe("the chat beside its question, big screen", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("the question stops growing and the chat takes the rest", async ({ page }) => {
    test.setTimeout(120_000);
    const round = await seedChatRound("board-big-");
    try {
      await openBoard(page, round.idle);
      const side = await openChatSide(page, round.login, false);
      const big = page.getByTestId(`board-chat-${round.login.workspaceId}`);
      const [question, chat] = [await boxOf(big), await boxOf(side)];
      expect(question.width).toBeLessThanOrEqual(680);
      // No empty band: the chat reaches the board's right edge.
      expect(chat.x - (question.x + question.width)).toBeLessThan(60);
      expect(chat.x + chat.width).toBeGreaterThan(1880);
      await shootTo(page, "side-1920x1080-open");
    } finally {
      await cleanChatRound(round);
    }
  });
});

test.describe("a to-do on an iPad held upright", () => {
  test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true });

  // The to-do box is shorter there than one row with its Skip panel open.
  test("Skip brings its panel into sight", async ({ page }) => {
    const chat = await seedMockAgentWorkspace({
      repoPrefix: "board-skip-tall-",
      title: "Demo page",
      initialPrompt: "Build the demo page.",
      featureValues: { mockAssistantResponses: [TWO_COMMANDS_REPLY, "Noted."] },
    });
    try {
      await chat.client.waitForFinish(chat.agentId, 30_000);
      await page.goto("/board");
      const todos = page.getByTestId("board-todos");
      await todos
        .getByTestId(/^board-todo-skip-t/)
        .first()
        .tap();
      await expect(todos.getByTestId("board-todo-skip-panel-send")).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath("board-skip-tall.png") });
      await todos.getByTestId("board-todo-skip-panel-send").tap();
      await expect(todos.getByTestId(/^board-todo-skip-t/)).toHaveCount(1, { timeout: 30_000 });
    } finally {
      await chat.cleanup();
    }
  });
});

test.describe("the chat beside its question, iPad upright", () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test("the chat sits on top and the dragged split survives a reload", async ({ page }) => {
    test.setTimeout(120_000);
    const round = await seedChatRound("board-tall-");
    try {
      await openBoard(page, round.idle);
      const side = await openChatSide(page, round.login, false);
      const big = page.getByTestId(`board-chat-${round.login.workspaceId}`);
      const before = await boxOf(side);
      expect(before.y + before.height).toBeLessThan((await boxOf(big)).y);
      await shootTo(page, "tall-820x1180-open");

      const handle = await boxOf(page.getByTestId("board-chat-split-handle"));
      const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 100, { steps: 5 });
      await page.mouse.move(x, y - 200, { steps: 5 });
      await page.mouse.up();
      await expect.poll(async () => (await boxOf(side)).height).toBeLessThan(before.height - 150);
      const dragged = (await boxOf(side)).height;
      await shootTo(page, "tall-820x1180-dragged");

      // Closed and opened again, and after a reload: the same split.
      await side.getByTestId("board-chat-close").click();
      await expect(side).toHaveCount(0);
      await openChatSide(page, round.login, false);
      expect(Math.abs((await boxOf(side)).height - dragged)).toBeLessThan(3);
      await page.reload();
      await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
      await openChatSide(page, round.login, false);
      await expect.poll(async () => Math.abs((await boxOf(side)).height - dragged)).toBeLessThan(3);

      // A dragged handle never hides a side.
      const low = await boxOf(page.getByTestId("board-chat-split-handle"));
      await page.mouse.move(low.x + low.width / 2, low.y + low.height / 2);
      await page.mouse.down();
      await page.mouse.move(low.x + low.width / 2, 1170, { steps: 8 });
      await page.mouse.up();
      expect((await boxOf(page.getByTestId("board-chat-split-handle"))).y).toBeLessThan(900);
    } finally {
      await cleanChatRound(round);
    }
  });
});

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
