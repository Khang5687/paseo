import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { fillComposerDraft } from "../support/helpers/composer";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { ageStoredTodos } from "../support/helpers/old-todos";

// Your to-dos (owner decisions Q277, Q278, Q532, Q533): the owner's own items from the `Left to do`
// section of every chat show on Needs you under the questions, with Run for the commands they name
// and Done. An item that names a command waits like a question: it adds 1 to the purple count. A
// Run that ends with exit 0 ticks it off on every device. Its result sends nothing: a chip
// `C1 · exit 0` waits in the composer (Q606, Q607) and goes with the owner's next message as
// "ran C1, exit 0" and the end of the output (Q585), folded in the chat until tapped. Done ticks any
// item off and tells the chat "done: <item>". See docs/owner-todos.md.

const TODO_REPLY = [
  "The demo page is ready.",
  "",
  "C1: prints a hello line",
  "```bash",
  "echo hello-from-todos",
  "```",
  "",
  "Done: no, because two steps are yours.",
  "",
  "Left to do:",
  "- **You:** answer Q277 from the demo page;",
  "- **You, from before:**",
  "  - run C1 (prints a hello line);",
  "  - install the phone app by hand once;",
  "- **Me:** start the build.",
].join("\n");

// Replies without a `Left to do` section leave the list as it was.
const ACK_REPLY = "Noted.";

// The owner's own row (2026-12-23): the longest text beside three buttons.
const LONG_TODO =
  "chọn cách 1 (Khánh gửi form, nộp file CSV trước tối 24/12) hoặc cách 2 (chạy C3). Chuyển tin nhắn ở trên cho Khánh.";

const SKIP_REPLY = [
  "C3: trả mã về bản có ghi rõ (chỉ chạy nếu bạn chọn cách 2)",
  "```bash",
  "git restore phan_tich.py",
  "```",
  "Skip C3 if: bạn chọn cách 1; Khánh has already sent the form to both class groups",
  "",
  "C4: clears the old cache",
  "```bash",
  "echo cleared",
  "```",
  "",
  "C5: `echo stop`",
  "",
  "C6: `echo start`",
  "",
  "Left to do:",
  "- **You:**",
  `  - ${LONG_TODO}`,
  "  - run C4 (clears the old cache)",
  "  - run C5 and C6 (restarts it)",
  "- **Me:** start the build.",
].join("\n");

async function seedTodoChat(prefix: string, replies = [TODO_REPLY, ACK_REPLY, ACK_REPLY]) {
  // A second project, because the project strip (rail, chips, Needs you entry) shows from two up.
  const idle = await seedMockAgentWorkspace({
    repoPrefix: `idle-${prefix}`,
    title: "Idle chat",
    initialPrompt: "Hello.",
    featureValues: { mockAssistantResponses: ["Hi."] },
  });
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Demo page",
    initialPrompt: "Build the demo page.",
    featureValues: { mockAssistantResponses: replies },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  const cleanup = async () => {
    await workspace.cleanup();
    await idle.cleanup();
  };
  return { workspace, cleanup };
}

// C1's result waits in the composer as a chip; nothing reached the chat yet.
async function expectRunChip(page: Page) {
  const chip = page.getByTestId("composer-run-result-C1");
  await expect(chip).toContainText("C1 · exit 0", { timeout: 30_000 });
  await expect(page.getByTestId("todo-run-output-toggle")).toHaveCount(0);
  return chip;
}

// The owner's next message carries the chip: the sent bubble has its words and the folded result.
async function sendWithRunChip(page: Page, text: string) {
  // The Send button, since Enter adds a line on a phone.
  await fillComposerDraft(page, text);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByTestId("composer-run-result-C1")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout: 30_000 });
  const toggle = page.getByTestId("todo-run-output-toggle");
  await expect(toggle).toHaveText("C1 · exit 0 · 1 line", { timeout: 30_000 });
  await expect(page.getByTestId("todo-run-output")).toHaveCount(0);
  return toggle;
}

function todoRow(page: Page, text: string) {
  return page.getByTestId("needs-you-todos").locator('[data-testid^="needs-you-todo-t"]', {
    hasText: text,
  });
}

// Run on the item that names C1 opens the chat's Run card under the row; its Run starts it. The
// clean exit ticks the item off, so its row (and the card under it) goes away.
async function runC1(page: Page, press: "tap" | "click") {
  const section = page.getByTestId("needs-you-todos");
  await section.getByTestId(/^needs-you-todo-run-t[0-9a-f]+-C1$/)[press]();
  const card = section.getByTestId("code-run-card");
  await card.getByTestId("code-run-confirm")[press]();
  await expect(section).toContainText("Your to-dos · 2", { timeout: 30_000 });
  await expect(section).not.toContainText("Prints a hello line");
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("to-dos list every You item, run their command, and Done tells the chat", async ({
    page,
  }) => {
    const { workspace, cleanup } = await seedTodoChat("owner-todos-phone-");
    try {
      await openAgentRoute(page, workspace);
      await expect(page.getByText("install the phone app by hand once;")).toBeVisible({
        timeout: 30_000,
      });
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      // The item that names C1 waits like a question; the two plain items add nothing.
      const chip = page.getByTestId("sidebar-project-chip-needs-you");
      await expect(chip.getByTestId("sidebar-needs-you-chip-count")).toHaveText("1", {
        timeout: 30_000,
      });
      await chip.tap();

      await expect(page.getByTestId(/^needs-you-commands-/)).toContainText(
        "Waiting on you: prints a hello line",
        { timeout: 30_000 },
      );
      const section = page.getByTestId("needs-you-todos");
      await expect(section).toContainText("Your to-dos · 3", { timeout: 30_000 });
      await expect(section).toContainText("Answer Q277 from the demo page");
      // What C1 does, once: the item's own "run C1 (prints a hello line)" adds nothing.
      await expect(section).toContainText(/Prints a hello lineC1 · Runs on /);
      await expect(section).not.toContainText("run C1", { ignoreCase: true });
      await expect(section).toContainText("Install the phone app by hand once");
      await expect(section).not.toContainText("start the build");
      await expect(page.getByTestId("needs-you-empty")).toHaveCount(0);
      // The menu slides away after the tap; a trial tap waits until nothing covers the rows.
      await section
        .getByTestId(/^needs-you-todo-done-/)
        .first()
        .tap({ trial: true });
      await page.screenshot({ path: test.info().outputPath("owner-todos-phone.png") });

      await runC1(page, "tap");
      await page.screenshot({ path: test.info().outputPath("owner-todos-ran-phone.png") });

      await todoRow(page, "install the phone app by hand once")
        .getByTestId(/^needs-you-todo-done-/)
        .tap();
      await expect(page.getByText("Done on all your devices · chat told")).toBeVisible();
      await expect(section).toContainText("Your to-dos · 1", { timeout: 30_000 });
      await expect(section).not.toContainText("Install the phone app by hand once");
      await page.screenshot({ path: test.info().outputPath("owner-todos-done-phone.png") });

      // The chat got both lines, and its next replies (no `Left to do`) did not bring them back.
      await workspace.client.waitForFinish(workspace.agentId, 30_000);
      await section.getByText("answer Q277 from the demo page").tap();
      await expect(
        page.getByText("done: install the phone app by hand once", { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      const runChip = await expectRunChip(page);
      await page.screenshot({ path: test.info().outputPath("owner-todos-chip-phone.png") });
      // The chip opens the output the agent will get.
      await runChip.getByRole("button", { name: "Open C1 output", exact: true }).tap();
      await expect(page.getByTestId("run-result-output")).toHaveText("hello-from-todos");
      await expect(page.getByTestId("run-result-output")).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath("owner-todos-chip-open-phone.png") });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("run-result-sheet")).toHaveCount(0);

      const ran = await sendWithRunChip(page, "looks good");
      await page.screenshot({ path: test.info().outputPath("owner-todos-chat-phone.png") });
      // A tap opens the output and the full log's place on the host that ran it.
      await ran.tap();
      await expect(page.getByTestId("todo-run-output")).toHaveText("hello-from-todos");
      await expect(
        page.getByText(/^Full log on .+: \/.+\/command-runs\/C1-paseo-run-\w+\.log$/),
      ).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("owner-todos-chat-open-phone.png") });
    } finally {
      await cleanup();
    }
  });
});

// The panel fades and slides in; the screenshot waits until it sits still at full opacity.
async function waitForPanelSettled(panel: Locator, press: "tap" | "click") {
  await panel.getByTestId(/^chat-todo-done-/)[press]({ trial: true });
  await expect
    .poll(() =>
      panel.evaluate((element) => {
        for (let node: Element | null = element; node; node = node.parentElement) {
          if (Number(getComputedStyle(node).opacity) < 1) return false;
        }
        return true;
      }),
    )
    .toBe(true);
}

// The chat itself says why its dot is purple (owner decision Q577): "Waiting on you: prints a hello
// line" beside the questions bar, with the same Run and Done as the to-do row on Needs you. Plain
// to-dos stay off it, since they never make the chat wait.
test.describe("waiting on you line in the chat", () => {
  test.describe("phone width", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("shows the command to-do and Done removes it", async ({ page }) => {
      const { workspace, cleanup } = await seedTodoChat("waiting-line-phone-");
      try {
        await openAgentRoute(page, workspace);
        const pill = page.getByTestId("waiting-commands-pill");
        await expect(pill).toContainText("Waiting on you: prints a hello line", {
          timeout: 30_000,
        });
        await page.screenshot({ path: test.info().outputPath("waiting-line-phone.png") });
        await pill.tap();

        const panel = page.getByTestId("waiting-commands-panel");
        await expect(panel).toContainText(/^Prints a hello lineC1 · Runs on /);
        await expect(panel).not.toContainText("Install the phone app by hand once");
        await expect(panel.getByTestId(/^chat-todo-run-t[0-9a-f]+-C1$/)).toHaveText("Run");
        await waitForPanelSettled(panel, "tap");
        await page.screenshot({ path: test.info().outputPath("waiting-line-panel-phone.png") });

        await panel.getByTestId(/^chat-todo-done-/).tap();
        await expect(page.getByText("Done on all your devices · chat told")).toBeVisible();
        await expect(pill).toHaveCount(0, { timeout: 30_000 });
        await expect(
          page.getByText("done: run C1 (prints a hello line)", { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
      } finally {
        await cleanup();
      }
    });
  });

  test("desktop runs the command from the line and a clean run removes it", async ({ page }) => {
    const { workspace, cleanup } = await seedTodoChat("waiting-line-desktop-");
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("waiting-commands-pill");
      await expect(pill).toContainText("Waiting on you: prints a hello line", { timeout: 30_000 });
      await pill.click();
      const panel = page.getByTestId("waiting-commands-panel");
      await expect(panel).toContainText(/^Prints a hello lineC1 · Runs on /);
      await waitForPanelSettled(panel, "click");
      await page.screenshot({ path: test.info().outputPath("waiting-line-desktop.png") });

      await panel.getByTestId(/^chat-todo-run-t[0-9a-f]+-C1$/).click();
      await panel.getByTestId("code-run-card").getByTestId("code-run-confirm").click();
      await expect(pill).toHaveCount(0, { timeout: 30_000 });
      // ✕ drops the result: nothing reaches the chat, and the next message goes alone.
      const chip = await expectRunChip(page);
      const send = page.getByRole("button", { name: "Send message", exact: true });
      // The chip alone is something to send; without it an empty message is not.
      await expect(send).toBeEnabled();
      await chip.getByRole("button", { name: "Remove C1 result", exact: true }).click();
      await expect(chip).toHaveCount(0, { timeout: 30_000 });
      await expect(send).toHaveCount(0);
      await fillComposerDraft(page, "no result here");
      await page.getByRole("button", { name: "Send message", exact: true }).click();
      await expect(page.getByText("no result here", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByTestId("todo-run-output-toggle")).toHaveCount(0);
    } finally {
      await cleanup();
    }
  });
});

// Old asks fold away (owner decision Q643): 7 days after the last reply that listed them. The host
// decides, so a phone and a wide window with Needs you open both change with no new message.
test.describe("old to-dos", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test.describe.configure({ timeout: 300_000 });

  test("fold away on every device, stop the wait, and come back when listed again", async ({
    page,
  }) => {
    const host = await startIsolatedHostDaemon(
      `srv_old_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    );
    const chat = await seedMockAgentWorkspace({
      repoPrefix: "old-todos-",
      title: "Demo page",
      port: host.port,
      initialPrompt: "Build the demo page.",
      featureValues: { mockAssistantResponse: TODO_REPLY },
    });
    const idle = await seedMockAgentWorkspace({
      repoPrefix: "idle-old-todos-",
      title: "Idle chat",
    });
    const wide = await page.context().newPage();
    const screens = [page, wide];
    const shot = async (name: string) => {
      await page.screenshot({ path: test.info().outputPath(`old-todos-${name}-phone.png`) });
      await wide.screenshot({ path: test.info().outputPath(`old-todos-${name}-wide.png`) });
    };
    const wideCount = wide
      .getByTestId("sidebar-project-rail-needs-you")
      .getByTestId("sidebar-needs-you-count");
    const phoneChat = page.getByTestId(`needs-you-chat-${chat.workspaceId}`);
    try {
      await chat.client.waitForFinish(chat.agentId, 30_000);
      await page.goto("/needs-you");
      await addConnectedHostAndReload(page, {
        serverId: host.serverId,
        label: "Second box",
        port: host.port,
      });
      await wide.setViewportSize({ width: 1440, height: 900 });
      await wide.goto("/needs-you");
      for (const screen of screens) {
        await expect(screen.getByTestId("needs-you-todos")).toContainText("Your to-dos · 3", {
          timeout: 60_000,
        });
        await expect(screen.getByTestId("needs-you-old-todos")).toHaveCount(0);
      }
      await expect(wideCount).toHaveText("1", { timeout: 30_000 });
      await expect(phoneChat).toBeVisible();

      await host.restart(() => ageStoredTodos(host.paseoHome, chat.agentId, 8));
      for (const screen of screens) {
        await expect(screen.getByTestId("needs-you-old-todos")).toHaveText("Older (3)", {
          timeout: 60_000,
        });
        await expect(screen.getByTestId("needs-you-todos")).not.toContainText("Your to-dos");
        await expect(screen.getByTestId(/^needs-you-todo-done-/)).toHaveCount(0);
      }
      await expect(wideCount).toHaveCount(0, { timeout: 30_000 });
      await expect(phoneChat).toHaveCount(0);
      await shot("closed");

      const group = page.getByTestId("needs-you-old-todos");
      expect(Math.round((await group.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(44);
      await group.tap();
      await wide.getByTestId("needs-you-old-todos").click();
      for (const screen of screens) {
        const row = todoRow(screen, "Prints a hello line");
        await expect(row).toContainText("8 days old");
        await expect(row.getByTestId(/^needs-you-todo-run-t[0-9a-f]+-C1$/)).toBeVisible();
        await expect(row.getByRole("button", { name: "Skip C1", exact: true })).toBeVisible();
      }
      await shot("open");

      // Done works as before and tells the chat, whose next reply lists the other two again.
      await todoRow(page, "install the phone app by hand once")
        .getByTestId(/^needs-you-todo-done-/)
        .tap();
      for (const screen of screens) {
        await expect(screen.getByTestId("needs-you-todos")).toContainText("Your to-dos · 2", {
          timeout: 60_000,
        });
        await expect(screen.getByTestId("needs-you-old-todos")).toHaveCount(0);
      }
      await expect(wideCount).toHaveText("1", { timeout: 30_000 });
      await expect(phoneChat).toBeVisible();
      await shot("back");
    } finally {
      await wide.close();
      await idle.cleanup();
      await chat.cleanup();
      await host.close();
    }
  });
});

// Skip (owner, 2026-12-23: "i dont wanna run the command for no reason or for a custom whatever
// reason i might type in or agent can suggest me options"): a chip sends the agent's reason, the
// line his own words, and an empty line none. The chat reads which, and the item stays away.
async function skipThreeWays(page: Page, press: "tap" | "click") {
  // The last reply lists the same three items again; none may come back.
  const { workspace, cleanup } = await seedTodoChat(`skip-${press}-`, [
    SKIP_REPLY,
    ACK_REPLY,
    ACK_REPLY,
    SKIP_REPLY,
  ]);
  const shot = (name: string) =>
    page.screenshot({ path: test.info().outputPath(`skip-${name}-${press}.png`) });
  try {
    await openAgentRoute(page, workspace);
    const pill = page.getByTestId("waiting-commands-pill");
    await expect(pill).toContainText("Waiting on you: trả mã về bản có ghi rõ", {
      timeout: 30_000,
    });
    await expect(pill).toContainText("+3 more");
    await pill[press]();
    const chatPanel = page.getByTestId("waiting-commands-panel");
    await waitForPanelSettled(chatPanel.locator('[data-testid^="chat-todo-t"]').first(), press);
    await chatPanel.getByRole("button", { name: "Skip C3", exact: true })[press]();
    const skip = chatPanel.getByTestId("chat-todo-skip-panel");
    await expect(skip).toContainText("Skip C3?");
    await shot("chat");
    const chip = skip.getByRole("button", { name: "bạn chọn cách 1", exact: true });
    if (press === "tap") {
      // Touch sizes, and no keyboard until he asks for it.
      for (const button of [
        chip,
        chatPanel.getByRole("button", { name: "Skip C3", exact: true }),
      ]) {
        expect(Math.round((await button.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(44);
      }
      await expect(skip.getByTestId("chat-todo-skip-panel-text")).not.toBeFocused();
    }
    await chip[press]();
    await expect(page.getByText("Skipped on all your devices · chat told")).toBeVisible();
    await expect(pill).toContainText("Waiting on you: clears the old cache", { timeout: 30_000 });
    await expect(chatPanel).not.toContainText("chọn cách 1", { ignoreCase: true });
    if (press === "tap") {
      // The sheet covers the page on a phone: close it from its backdrop, as a finger does.
      const backdrop = page.getByRole("button", { name: "Bottom sheet backdrop" }).first();
      await page.touchscreen.tap(195, 24);
      await expect(backdrop).toHaveCount(0);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await page.getByTestId("sidebar-project-chip-needs-you").tap();
    } else {
      await page.keyboard.press("Escape");
      await expect(chatPanel).toHaveCount(0);
      await page.getByTestId("sidebar-project-rail-needs-you").click();
    }
    const section = page.getByTestId("needs-you-todos");
    await expect(section).toContainText("Your to-dos · 2", { timeout: 30_000 });

    await section.getByRole("button", { name: "Skip C4", exact: true })[press]();
    const line = section.getByTestId("needs-you-todo-skip-panel-text");
    await line.fill("  not today  ");
    await shot("needs-you");
    await section.getByTestId("needs-you-todo-skip-panel-send")[press]();
    await expect(section).toContainText("Your to-dos · 1", { timeout: 30_000 });

    await section.getByRole("button", { name: "Skip C5, C6", exact: true })[press]();
    await section.getByTestId("needs-you-todo-skip-panel-send")[press]();
    await expect(section).toHaveCount(0, { timeout: 30_000 });

    await openAgentRoute(page, workspace);
    for (const text of [
      "skipped C3: bạn chọn cách 1",
      "skipped C4: not today",
      "skipped C5, C6, no reason given",
    ]) {
      await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout: 30_000 });
    }
    // Two replies list the items: the first one and the answer to the last skip.
    await expect(page.getByText(LONG_TODO)).toHaveCount(2, { timeout: 30_000 });
    await workspace.client.waitForFinish(workspace.agentId, 30_000);
    await expect(pill).toHaveCount(0);
  } finally {
    await cleanup();
  }
}

test.describe("Skip at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("skips with the agent's reason, his own, and none", async ({ page }) => {
    await skipThreeWays(page, "tap");
  });
});

test("desktop skips with the agent's reason, his own, and none", async ({ page }) => {
  await skipThreeWays(page, "click");
});

// A command says what it is for (owner, 2026-12-23: "i dont even know what these commands are
// for"). The reply is the one he saw as "run C4, C5, C6", plus a command with no words.
const WHY_REPLY = [
  "C4: install the updated broker (needs sudo)",
  "```bash",
  "sudo ./install-broker.sh",
  "```",
  "C5: create the `thelink` stack",
  "```bash",
  "echo created",
  "```",
  "C6: store the Cloudflare token in that stack (it will ask you to paste it)",
  "```bash",
  "echo stored",
  "```",
  "C7: `echo mystery`",
  "",
  "Left to do:",
  "- **You:** make the token, then run C4, C5, C6",
  "- **You:** run C7",
].join("\n");

async function commandsSayWhy(page: Page, press: "tap" | "click") {
  const { workspace, cleanup } = await seedTodoChat(`why-${press}-`, [WHY_REPLY, ACK_REPLY]);
  const shot = (name: string) =>
    page.screenshot({ path: test.info().outputPath(`why-${name}-${press}.png`) });
  try {
    await openAgentRoute(page, workspace);
    const pill = page.getByTestId("waiting-commands-pill");
    await expect(pill).toContainText("Waiting on you: install the updated broker", {
      timeout: 30_000,
    });
    await expect(pill).toContainText("+3 more");
    await shot("line");
    await pill[press]();
    const panel = page.getByTestId("waiting-commands-panel");
    await waitForPanelSettled(panel.locator('[data-testid^="chat-todo-t"]').first(), press);
    await expect(panel).toContainText("Make the token, then run C4, C5, C6");
    const step = (label: string) =>
      panel.locator(`[data-testid^="chat-todo-step-"][data-testid$="-${label}"]`);
    await expect(step("C4")).toContainText(
      /Install the updated brokerC4 · Runs on [^·]+ · needs your password/,
    );
    await expect(step("C5")).toContainText("Create the thelink stack");
    await expect(step("C5")).not.toContainText("needs your password");
    await expect(panel).toContainText("The agent did not say what this does");
    await shot("chat");

    // In the chat he can read the command that came with no words.
    await panel.getByRole("button", { name: "Show command", exact: true })[press]();
    await expect(panel).toContainText("echo mystery");

    // A quiet step runs too. Its clean run ticks the step, and the item stays for the others.
    await step("C5").getByRole("button", { name: "Run C5", exact: true })[press]();
    await step("C5").getByTestId("code-run-confirm")[press]();
    await expect(step("C5").getByRole("img", { name: "Done", exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(step("C4").getByRole("img", { name: "Done", exact: true })).toHaveCount(0);
    await expect(pill).toContainText("+2 more");
    await shot("ran");

    await page.goto("/needs-you");
    const section = page.getByTestId("needs-you-todos");
    await expect(section).toContainText("Your to-dos · 2", { timeout: 30_000 });
    await expect(section.getByRole("img", { name: "Done", exact: true })).toHaveCount(1);
    await expect(page.getByTestId(/^needs-you-commands-/)).toContainText(
      "Waiting on you: install the updated broker +2 more",
    );
    await shot("needs-you");
    await section.getByRole("button", { name: "Open chat", exact: true })[press]();
    await expect(page.getByTestId("waiting-commands-pill")).toBeVisible({ timeout: 30_000 });
  } finally {
    await cleanup();
  }
}

// The owner's own item (2026-12-24): an email to send, and a command to run.
const TWO_JOBS_REPLY = [
  "C21: deletes the spare copy of your school sign-in that the recorder left on the Omen",
  "```bash",
  "echo deleted",
  "```",
  "",
  "Left to do:",
  "- **You:** send the code-link email to Dr. Dwight from Outlook Drafts, and run C21 (earlier message) to delete the spare copy of your school sign-in.",
].join("\n");

test.describe("two jobs in one item", () => {
  test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

  test("a clean run ticks its own job, and the other stays until Done", async ({ page }) => {
    const { workspace, cleanup } = await seedTodoChat("two-jobs-", [TWO_JOBS_REPLY, ACK_REPLY]);
    const shot = (name: string) =>
      page.screenshot({ path: test.info().outputPath(`two-jobs-${name}.png`) });
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("waiting-commands-pill");
      await pill.tap();
      const panel = page.getByTestId("waiting-commands-panel");
      await waitForPanelSettled(panel.locator('[data-testid^="chat-todo-t"]').first(), "tap");
      await expect(panel).toContainText("Outlook DraftsSkipDoneDeletes the spare copy");
      await expect(panel).not.toContainText("run C21", { ignoreCase: true });
      await shot("chat");

      await panel.getByRole("button", { name: "Run C21", exact: true }).tap();
      await panel.getByTestId("code-run-confirm").tap();
      // The chat waits on no command any more; the email is on Needs you until Done.
      await expect(pill).toHaveCount(0, { timeout: 30_000 });
      await page.goto("/needs-you");
      const section = page.getByTestId("needs-you-todos");
      await expect(section).toContainText("Your to-dos · 1", { timeout: 30_000 });
      await expect(section).toContainText("Send the code-link email to Dr. Dwight");
      await expect(section.getByRole("img", { name: "Done", exact: true })).toBeVisible();
      await shot("needs-you");
      await section.getByTestId(/^needs-you-todo-done-/).tap();
      await expect(section).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await cleanup();
    }
  });

  test("Skip takes the command, and the other job stays with its own Skip", async ({ page }) => {
    const { workspace, cleanup } = await seedTodoChat("skip-one-job-", [
      TWO_JOBS_REPLY,
      ACK_REPLY,
      ACK_REPLY,
    ]);
    const shot = (name: string) =>
      page.screenshot({ path: test.info().outputPath(`skip-one-job-${name}.png`) });
    try {
      await openAgentRoute(page, workspace);
      const pill = page.getByTestId("waiting-commands-pill");
      await pill.tap();
      const panel = page.getByTestId("waiting-commands-panel");
      await waitForPanelSettled(panel.locator('[data-testid^="chat-todo-t"]').first(), "tap");
      await panel.getByRole("button", { name: "Skip C21", exact: true }).tap();
      await panel.getByTestId("chat-todo-skip-panel-send").tap();
      await expect(pill).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByText("skipped C21, no reason given", { exact: true })).toBeVisible({
        timeout: 30_000,
      });

      await page.goto("/needs-you");
      const section = page.getByTestId("needs-you-todos");
      await expect(section).toContainText("Your to-dos · 1", { timeout: 30_000 });
      await expect(section).toContainText("from Outlook DraftsSkipped C21");
      await expect(section).not.toContainText("run C21", { ignoreCase: true });
      await shot("needs-you");
      await section.getByRole("button", { name: "Skip", exact: true }).tap();
      await expect(section.getByTestId("needs-you-todo-skip-panel")).toContainText(
        "Skip this to-do?",
      );
      await shot("again");
      await section.getByTestId("needs-you-todo-skip-panel-send").tap();
      await expect(section).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await cleanup();
    }
  });
});

test.describe("what a command is for, at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("titles, steps and a command with no words", async ({ page }) => {
    await commandsSayWhy(page, "tap");
  });
});

test("desktop says what each command is for", async ({ page }) => {
  await commandsSayWhy(page, "click");
});

test("desktop lists to-dos under the questions and Done removes the row", async ({ page }) => {
  const { workspace, cleanup } = await seedTodoChat("owner-todos-desktop-");
  try {
    await openAgentRoute(page, workspace);
    const rail = page.getByTestId("sidebar-project-rail-needs-you");
    await expect(rail).toBeVisible({ timeout: 30_000 });
    // The item that names C1 waits like a question.
    await expect(rail.getByTestId("sidebar-needs-you-count")).toHaveText("1", { timeout: 30_000 });
    await rail.click();

    const section = page.getByTestId("needs-you-todos");
    await expect(section).toContainText("Your to-dos · 3", { timeout: 30_000 });
    await expect(page.getByTestId(/^needs-you-commands-/)).toContainText(
      "Waiting on you: prints a hello line",
    );
    await page.screenshot({ path: test.info().outputPath("owner-todos-desktop.png") });

    await runC1(page, "click");
    await expect(rail.getByTestId("sidebar-needs-you-count")).toHaveCount(0, { timeout: 30_000 });
    await page.screenshot({ path: test.info().outputPath("owner-todos-ran-desktop.png") });

    await todoRow(page, "answer Q277 from the demo page")
      .getByTestId(/^needs-you-todo-done-/)
      .click();
    await expect(section).toContainText("Your to-dos · 1", { timeout: 30_000 });
    await expect(section).not.toContainText("Answer Q277 from the demo page");
    await page.screenshot({ path: test.info().outputPath("owner-todos-done-desktop.png") });

    // The run's result goes with the next message.
    await workspace.client.waitForFinish(workspace.agentId, 30_000);
    await section.getByText("install the phone app by hand once").click();
    await expectRunChip(page);
    await page.screenshot({ path: test.info().outputPath("owner-todos-chip-desktop.png") });
    await (await sendWithRunChip(page, "looks good")).click();
    await expect(page.getByTestId("todo-run-output")).toHaveText("hello-from-todos");
    await page.screenshot({ path: test.info().outputPath("owner-todos-chat-desktop.png") });
  } finally {
    await cleanup();
  }
});
