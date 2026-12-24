import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import {
  expectInReach,
  expectStreetLive,
  focusChat,
  openBoard,
  pickGraphics,
  press,
} from "../support/helpers/control-board";
import { STEPS_REPLY } from "../support/helpers/control-board-chats";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { seedMockAgentWorkspace, type MockAgentWorkspace } from "../support/helpers/mock-agent";
import { ageStoredTodos } from "../support/helpers/old-todos";

// The board's card for a chat that waits on commands (docs/control-board.md, "Act where the wait
// is"): it says what each command does, and the first key to press is in sight. On an iPad the card
// is the answer box under the chat.

const LONG_SENTENCE =
  "chọn cách 1 (Khánh gửi form, nộp file CSV trước tối 24/12) hoặc cách 2 (chạy C3). Chuyển tin nhắn ở trên cho Khánh, rồi báo lại cho mình biết nhóm chọn cách nào để mình sửa phần kết quả.";

const ONE_REPLY = [
  "C3: trả mã về bản có ghi rõ số liệu gốc (chỉ chạy nếu bạn chọn cách 2)",
  "```bash",
  "echo restored",
  "```",
  "Skip C3 if: bạn chọn cách 1; Khánh has already sent the form to both class groups",
  "",
  "Left to do:",
  `- **You:** ${LONG_SENTENCE}`,
].join("\n");

const WORDLESS_REPLY = [
  "C7: `echo mystery`",
  "",
  "Left to do:",
  "- **You:** run C7 when the old phone is on the charger and next to the router",
].join("\n");

const OLD_REPLY = [
  "C9: delete the files of the old build server",
  "```bash",
  "echo deleted",
  "```",
  "",
  "Left to do:",
  "- **You:** run C9 once the new build server has worked for a week",
].join("\n");

const TWICE_REPLY = [
  "C7: opens a private address so your iPad can install the app",
  "```bash",
  "echo opened",
  "```",
  "Skip C7 if: you use the cable",
  "",
  "Left to do:",
  "- **You:** run C7 (in my 08:10 report) so your iPad can install the app and you can test both pens",
].join("\n");

const SIDEWAYS = { width: 1180, height: 820 };
const UPRIGHT = { width: 820, height: 1180 };

/** The face of a key that is not lit. */
const QUIET = "rgb(51, 52, 60)";

async function seedWaiting(title: string, reply: string, port?: number) {
  const chat = await seedMockAgentWorkspace({
    repoPrefix: "board-commands-",
    title,
    ...(port === undefined ? {} : { port }),
    initialPrompt: `Work on ${title}.`,
    featureValues: { mockAssistantResponses: [reply, "Noted.", "Noted.", "Noted."] },
  });
  await chat.client.waitForFinish(chat.agentId, 30_000);
  return chat;
}

function shoot(page: Page, name: string): Promise<Buffer> {
  return page.screenshot({ path: test.info().outputPath(`board-command-${name}.png`) });
}

async function expectOnlyLit(card: Locator, lit: Locator): Promise<void> {
  await expect(lit).not.toHaveCSS("background-color", QUIET);
  for (const key of await card.getByTestId(/^board-big-(run|explain|skip|done)-/).all()) {
    if ((await key.getAttribute("data-testid")) === (await lit.getAttribute("data-testid"))) {
      continue;
    }
    await expect(key).toHaveCSS("background-color", QUIET);
  }
}

async function runInBigArea(page: Page, label: string, tap: boolean): Promise<void> {
  const view = page.getByTestId(/^board-todo-run-view-/);
  await press(page.getByTestId(`board-big-run-${label}`), tap);
  await press(view.getByTestId("code-run-confirm"), tap);
  await expect(view).toContainText("exit 0", { timeout: 30_000 });
  await press(page.getByTestId("board-todo-run-close"), tap);
}

interface WaitingChats {
  steps: MockAgentWorkspace;
  one: MockAgentWorkspace;
  wordless: MockAgentWorkspace;
}

/** Three chats that wait on commands, in the order Next chat walks them. */
async function withWaitingChats(run: (chats: WaitingChats) => Promise<void>): Promise<void> {
  const seeded: MockAgentWorkspace[] = [];
  const seed = async (title: string, reply: string) => {
    const chat = await seedWaiting(title, reply);
    seeded.push(chat);
    return chat;
  };
  try {
    await run({
      steps: await seed("theLink", STEPS_REPLY),
      one: await seed("Group project", ONE_REPLY),
      wordless: await seed("Old phone", WORDLESS_REPLY),
    });
  } finally {
    for (const chat of seeded) await chat.cleanup();
  }
}

for (const size of [SIDEWAYS, UPRIGHT]) {
  const name = `${size.width}x${size.height}`;
  test.describe(`a chat that waits on commands under the street, ${name}`, () => {
    test.use({ viewport: size });

    test("shows the first key to press with no scroll", async ({ page }) => {
      test.setTimeout(240_000);
      await withWaitingChats(async ({ steps, one, wordless }) => {
        await openBoard(page, steps);
        await expect(page.getByTestId("board-count-need-you")).toContainText("3");
        await pickGraphics(page, "low", false);
        await expectStreetLive(page);
        for (const [shot, chat, lit] of [
          ["steps", steps, "board-big-run-C4"],
          ["one", one, "board-big-run-C3"],
          ["wordless", wordless, "board-big-explain-C7"],
        ] as const) {
          const card = page.getByTestId(`board-chat-${chat.workspaceId}`);
          if (chat !== steps) await page.getByTestId("board-next-chat").click();
          await expectInReach(card.getByTestId(lit));
          await expectOnlyLit(card, card.getByTestId(lit));
          await shoot(page, `${shot}-${name}`);
        }
      });
    });
  });
}

test.describe("a chat that waits on commands, iPad", () => {
  test.use({ viewport: SIDEWAYS });

  test("says what each command is for, ticks what ran, and skips", async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() =>
      localStorage.setItem(
        "@paseo:app-settings",
        JSON.stringify({ theme: "light", chatDisplay: "full" }),
      ),
    );
    await withWaitingChats(async ({ steps, one, wordless }) => {
      await openBoard(page, steps);
      const card = await focusChat(page, steps, false);
      await expect(card).toContainText("Make the token, then run C4, C5, C6");
      await expect(card).toContainText("Make the Cloudflare token the site needs");
      await expect(card).toContainText("C4 · Runs on ");
      await expect(card).toContainText(/C5 · Runs on [^·]+ · needs your password/);
      await expect(card).not.toContainText("Waiting on you");

      // A clean run ticks its step, and the next one gets the light.
      await runInBigArea(page, "C4", false);
      await expect(card.getByRole("img", { name: "Done", exact: true })).toHaveCount(1);
      await expectOnlyLit(card, card.getByTestId("board-big-run-C5"));
      await shoot(page, "steps-ran");

      // Skip opens in place of the steps, so his answer is in sight too.
      await page.getByTestId("board-next-chat").click();
      const single = page.getByTestId(`board-chat-${one.workspaceId}`);
      await single.getByRole("button", { name: "Skip C3", exact: true }).click();
      const reason = single.getByRole("button", { name: "bạn chọn cách 1", exact: true });
      await expect(reason).toBeInViewport({ ratio: 1 });
      // Dark in a light app theme, also after the field, which redraws alone, took the focus.
      const panel = single.getByTestId("board-big-skip-panel");
      const words = single.getByTestId("board-big-skip-panel-text");
      await expectInReach(words);
      await words.fill("later");
      await expect(single.getByTestId("board-big-skip-panel-text-container")).toHaveCSS(
        "background-color",
        "rgb(12, 12, 15)",
      );
      await expect(words).toHaveCSS("color", "rgb(236, 236, 241)");
      await expect(reason).toHaveCSS("background-color", "rgb(36, 36, 43)");
      await words.fill("");
      // One key says Skip, and the key that opened the panel closes it.
      await expect(single.getByRole("button", { name: /^Skip/ })).toHaveCount(1);
      await expect(single.getByRole("button", { name: "I did it myself" })).toHaveCount(0);
      await shoot(page, "skip");
      await single.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(panel).toHaveCount(0);
      await expect(single.getByTestId("board-big-run-C3")).toBeVisible();
      await single.getByRole("button", { name: "Skip C3", exact: true }).click();
      await reason.click();
      await expect(single.getByTestId("board-big-run-C3")).toHaveCount(0, { timeout: 30_000 });

      // With no words from the agent, the command itself shows, and the lit key asks what it does.
      await page.getByTestId(`board-next-${wordless.workspaceId}`).click();
      const silent = page.getByTestId(`board-chat-${wordless.workspaceId}`);
      await expect(silent).toContainText("The agent did not say what this does");
      const code = silent.getByTestId("board-big-code-C7");
      await expect(code).toHaveText("echo mystery");
      await expect(code).toHaveCSS("background-color", "rgb(8, 8, 10)");
      await shoot(page, "wordless");
      await silent.getByTestId("board-big-explain-C7").click();
      await expect(
        silent.getByTestId("user-message").filter({ hasText: "What does C7 do?" }),
      ).toBeVisible({ timeout: 30_000 });
    });
  });
});

test.describe("a chat that waits on commands, phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("says what each command is for and runs the first by tapping", async ({ page }) => {
    const chat = await seedWaiting("theLink", STEPS_REPLY);
    try {
      await page.goto("/board");
      const card = await focusChat(page, chat, true);
      await expect(card.getByTestId("board-big-run-C4")).toBeInViewport({ ratio: 1 });
      await shoot(page, "steps-phone");
      await runInBigArea(page, "C4", true);
      await expect(card.getByRole("img", { name: "Done", exact: true })).toHaveCount(1);
      await card.getByRole("button", { name: "Done", exact: true }).tap();
      await expect(page.getByTestId("board-todos")).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await chat.cleanup();
    }
  });
});

for (const phone of [false, true]) {
  test.describe(`a to-do that its command's title says already, ${phone ? "phone" : "iPad"}`, () => {
    test.use(
      phone
        ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
        : { viewport: SIDEWAYS },
    );

    test("is said once, and names what he skips", async ({ page }) => {
      const chat = await seedWaiting("iPad pens", TWICE_REPLY);
      try {
        await page.goto("/board");
        const big = await focusChat(page, chat, phone);
        const words = page.getByTestId(/^board-big-todo-/);
        await expect(words).toContainText(
          "Opens a private address so your iPad can install the app",
        );
        await expect(words).not.toContainText("08:10 report");
        if (phone) {
          const row = page.getByTestId(/^board-todo-row-/);
          await expect(row).toContainText(
            /^Opens a private address so your iPad can install the appC7 · Runs on /,
          );
          await expect(row).not.toContainText("08:10 report");
        }
        await press(big.getByRole("button", { name: "Skip C7", exact: true }), phone);
        await expect(words).toContainText("Run C7 (in my 08:10 report)");
        await expect(words).not.toContainText("Opens a private address");
      } finally {
        await chat.cleanup();
      }
    });
  });
}

test.describe("old to-dos on the board", () => {
  test.use({ viewport: SIDEWAYS });

  test("stay in a closed group at the bottom and off the other chat's box", async ({ page }) => {
    test.setTimeout(300_000);
    const host = await startIsolatedHostDaemon(
      `srv_old_board_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    );
    const seeded: MockAgentWorkspace[] = [];
    try {
      const old = await seedWaiting("Build server", OLD_REPLY, host.port);
      seeded.push(old);
      const now = await seedWaiting("theLink", STEPS_REPLY);
      seeded.push(now);
      await page.goto("/board");
      await addConnectedHostAndReload(page, {
        serverId: host.serverId,
        label: "Second box",
        port: host.port,
      });
      const oldRow = page.getByTestId(`board-next-${old.workspaceId}`);
      await expect(oldRow).toContainText("delete the files of the old build server", {
        timeout: 60_000,
      });
      const group = page.getByTestId("board-old-todos");
      await expect(group).toHaveCount(0);

      await host.restart(() => ageStoredTodos(host.paseoHome, old.agentId, 8));
      await expect(group).toHaveText(/Older \(1\)$/, { timeout: 60_000 });
      await expect(oldRow).toHaveCount(0);
      await expect(page.getByTestId("board-count-need-you")).toContainText("1");
      const card = await focusChat(page, now, false);
      await expect(card).not.toContainText("C9");
      await shoot(page, "older-closed");

      await group.click();
      for (const size of [SIDEWAYS, UPRIGHT]) {
        await page.setViewportSize(size);
        await oldRow.click();
        const box = page.getByTestId(`board-chat-${old.workspaceId}`);
        await expect(box).toContainText("8 days old");
        const run = box.getByRole("button", { name: "Run C9", exact: true });
        await expectInReach(run);
        await expect(run).toHaveCSS("background-color", QUIET);
        for (const name of ["Skip C9", "I did it myself", "Ask me again, fresh"]) {
          await expectInReach(box.getByRole("button", { name, exact: true }));
        }
        await shoot(page, `older-open-${size.width}x${size.height}`);
      }

      // The phone's board has them in a closed group too, whose rows come into sight.
      // It shows the open chat first, as it is.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByTestId("board-chat-close").click();
      const row = page
        .getByTestId("board-todos")
        .locator('[data-testid^="board-todo-row-"]', { hasText: "run C9 once" });
      const run = row.getByRole("button", { name: "Run C9", exact: true });
      await expect(async () => {
        if ((await group.getAttribute("aria-expanded")) === "true") await group.click();
        await group.click();
        await expect(run).toBeInViewport({ ratio: 1, timeout: 2_000 });
      }).toPass();
      await expect(row).toContainText("8 days old");
      await shoot(page, "older-open-phone");
    } finally {
      for (const chat of seeded) await chat.cleanup();
      await host.close();
    }
  });
});
