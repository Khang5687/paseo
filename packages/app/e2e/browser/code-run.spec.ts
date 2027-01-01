import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import {
  agentStopButton,
  attachComposerTestImage,
  composerLocator,
  expectComposerFocused,
  expectComposerText,
  fillComposerDraft,
  startRunningMockAgent,
} from "../support/helpers/composer";
import {
  editQueuedMessage,
  expectHostHasQueued,
  queuePill,
} from "../support/helpers/composer-queue";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";
import { expectTerminalBufferLine, terminalInput } from "../support/helpers/terminal-dsl";

const PHONE = { width: 390, height: 844 };
const SECRET = "hunter2-secret";

// Untagged fences mirror what agents write for one-liners; only command-shaped ones get Run.
const ASSISTANT_MARKDOWN = [
  "The script is ready. Run this:",
  "",
  "```",
  'echo "hello from $(basename "$PWD")"',
  "```",
  "",
  "Then the prompt:",
  "",
  "```sh",
  "printf 'Password: '; read -rs secret; echo; echo \"length=${#secret}\"",
  "```",
  "",
  "Confirm it:",
  "",
  "```bash",
  "printf 'Proceed? [y/N] '; read -r answer; echo \"answer=$answer\"",
  "```",
  "",
  "In a full-screen program:",
  "",
  "```sh",
  "printf '\\033[?1049h\\033[HPassword: '; read -rs secret; printf '\\033[?1049l'; echo \"screen=${#secret}\"",
  "```",
  "",
  "Several questions, then notes:",
  "",
  "```bash",
  "printf 'Website: '; read -r site; printf 'Password: '; read -rs pass; echo; echo 'Notes (an empty line ends them):'; notes=0; while IFS= read -r line && [ -n \"$line\" ]; do notes=$((notes+1)); done; echo \"site=[$site] pass=${#pass} notes=$notes\"",
  "```",
  "",
  "Later, as admin:",
  "",
  "```",
  "sudo bash /tmp/control-room-buttons-tab-apply.sh",
  "```",
  "",
  "```",
  "Done in 3s.",
  "```",
  "",
  "```ts",
  "const notRunnable = true;",
  "```",
  "",
  "Prompts whose words mislead a guess from the text:",
  "",
  "```sh",
  "printf 'Reset password: type a hint: '; read -r hint; printf '2FA key: '; stty -echo; read -r key; stty echo; echo; echo \"hint=$hint key=${#key}\"",
  "```",
  "",
  "A long address:",
  "",
  "```sh",
  "echo \"Open https://example.com/sign-in?state=$(printf 'a%.0s' $(seq 400))&end=1\"",
  "```",
  "",
  "A script in a pty of its own, the way sudo runs one:",
  "",
  "```sh",
  "SHELL=/bin/bash script -qec 'read -rsp \"Google client secret (hidden): \" key; echo; echo key=${#key}' /dev/null",
  "```",
].join("\n");

async function openSeededChat(page: Page, viewport = PHONE) {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "code-run-",
    title: "Code run",
    initialPrompt: "Show the commands.",
    featureValues: { mockAssistantResponse: ASSISTANT_MARKDOWN },
  });
  await agent.client.waitForAgentUpsert(
    agent.agentId,
    (snapshot) => snapshot.status === "idle",
    30_000,
  );
  await page.setViewportSize(viewport);
  await openAgentRoute(page, agent);
  return agent;
}

/** Full-page shot with the card centered, so the evidence shows the card in its chat. */
async function shot(page: Page, name: string) {
  await page
    .getByTestId("code-run-card")
    .evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/**
 * The answer box fills its row: Send ends where the output box ends, at the card's inner edge.
 * A box that keeps its own narrow width leaves Send halfway across the card.
 */
async function expectAnswerFillsRow(card: Locator) {
  const send = await card.getByTestId("code-run-answer-send").boundingBox();
  const output = await card.getByTestId("code-run-output").boundingBox();
  if (!send || !output) throw new Error("Expected the Send button and the output box");
  expect(Math.abs(send.x + send.width - (output.x + output.width))).toBeLessThanOrEqual(1);
}

test("runs a shell fence from the hover control on desktop", async ({ page }) => {
  const agent = await openSeededChat(page, { width: 1280, height: 900 });
  try {
    await page.getByText('echo "hello from', { exact: false }).first().hover();
    await page.getByTestId("code-block-run").first().click();
    await shot(page, "code-run-confirm-desktop");
    await page.getByTestId("code-run-confirm").click();
    const card = page.getByTestId("code-run-card");
    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText("hello from code-run-");
    await shot(page, "code-run-desktop");
  } finally {
    await agent.cleanup();
  }
});

test("runs an untagged one-liner by tap and reattaches after reload", async ({ page }) => {
  // React Native Web logs this for a bare string inside a View; code blocks once had one.
  const textNodeErrors: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Unexpected text node")) textNodeErrors.push(message.text());
  });
  const agent = await openSeededChat(page);
  try {
    const runButtons = page.getByTestId("code-block-run");
    // Two untagged commands, five sh and two bash; the output block and the ts fence get no Run.
    await expect(runButtons).toHaveCount(9);
    await expect(page.getByTestId("code-run-risk")).toHaveText("Runs as admin");
    const firstRun = await runButtons.first().boundingBox();
    expect(firstRun?.height).toBeGreaterThanOrEqual(44);

    await runButtons.first().click();
    const card = page.getByTestId("code-run-card");
    await expect(card.getByTestId("code-run-where")).toContainText("Runs on");
    const commandField = card.getByTestId("code-run-command");
    await expect(commandField).toHaveValue('echo "hello from $(basename "$PWD")"');
    // A one-line command starts as a one-line box, and a second line grows it.
    const commandBox = card.getByTestId("code-run-command-container");
    const oneLine = await commandBox.boundingBox();
    expect(oneLine?.height).toBeLessThanOrEqual(36);
    await commandField.fill('echo "hello from $(basename "$PWD")"\necho second');
    await expect
      .poll(async () => (await commandBox.boundingBox())?.height ?? 0)
      .toBeGreaterThan((oneLine?.height ?? 0) + 10);
    await commandField.fill('echo "hello from $(basename "$PWD")"');
    await expect.poll(async () => (await commandBox.boundingBox())?.height).toBe(oneLine?.height);
    await shot(page, "code-run-confirm-390");
    expect(textNodeErrors).toEqual([]);
    await card.getByTestId("code-run-confirm").click();

    // The run stays open while you watch it finish; its status line folds and unfolds it.
    await expect(card.getByText(/Done · exit 0 · \d+s/)).toBeVisible({ timeout: 20_000 });
    const output = card.getByTestId("code-run-output");
    await expect(output).toContainText("hello from code-run-");
    await expect(output).not.toContainText("paseo-run-");
    await shot(page, "code-run-finished-390");
    await card.getByTestId("code-run-status").click();
    await expect(output).toHaveCount(0);
    await card.getByTestId("code-run-status").click();

    await card.getByTestId("code-run-send").click();
    await expect(card.getByTestId("code-run-send")).toHaveText("Added to your message");
    const chip = page.getByTestId("composer-run-result-echo");
    await expect(chip).toContainText("echo · exit 0");
    await expectComposerText(page, "");
    await expect(composerLocator(page)).toBeFocused();

    // A success found on return opens folded to its status line. The host kept the chip.
    await page.reload();
    await expect(chip).toContainText("echo · exit 0", { timeout: 30_000 });
    const reattached = page.getByTestId("code-run-card");
    await expect(reattached.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(reattached.getByTestId("code-run-output")).toHaveCount(0);
    await reattached.getByTestId("code-run-status").click();
    await expect(reattached.getByTestId("code-run-output")).toContainText("hello from code-run-");
  } finally {
    await agent.cleanup();
  }
});

test("answers a password prompt without showing the secret", async ({ page }) => {
  const agent = await openSeededChat(page);
  try {
    await page.getByTestId("code-block-run").nth(1).click();
    await page.getByTestId("code-run-confirm").click();

    const card = page.getByTestId("code-run-card");
    const answer = card.getByTestId("code-run-answer");
    await expect(answer).toHaveAttribute("type", "password", { timeout: 20_000 });
    await expect(answer).toBeFocused();
    await expect(card.getByText("Password", { exact: true })).toBeVisible();
    await expectAnswerFillsRow(card);
    await shot(page, "code-run-password-390");
    await answer.fill(SECRET);
    await answer.press("Enter");

    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText(`length=${SECRET.length}`);
    await expect(card).not.toContainText(SECRET);
  } finally {
    await agent.cleanup();
  }
});

test("answers a yes/no prompt with a chip", async ({ page }) => {
  const agent = await openSeededChat(page);
  try {
    await page.getByTestId("code-block-run").nth(2).click();
    await page.getByTestId("code-run-confirm").click();

    const card = page.getByTestId("code-run-card");
    const yes = card.getByTestId("code-run-chip-yes");
    await expect(yes).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-stop")).toBeVisible();
    await shot(page, "code-run-chips-390");
    await yes.click();

    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText("answer=y");
  } finally {
    await agent.cleanup();
  }
});

test("a run shows on another device, stops when the job ends, and X asks first", async ({
  page,
}) => {
  const cleaning = `bash -c 'trap "echo cleaning; sleep 5; echo clean; exit 3" INT; echo working; sleep 300 & wait'`;
  const agent = await openCommandsChat(page, "run-devices-", [
    "```bash",
    cleaning,
    "```",
    "",
    "```bash",
    "sleep 300",
    "```",
  ]);
  const other = await page.context().newPage();
  try {
    await other.setViewportSize(PHONE);
    await openAgentRoute(other, agent);
    await expect(other.getByTestId("code-block-run")).toHaveCount(2);

    const mine = await runNext(page, 0, "click");
    await expect(mine.getByTestId("code-run-output")).toContainText("working", { timeout: 20_000 });
    const theirs = other.getByTestId("code-run-card").first();
    await expect(theirs.getByTestId("code-run-output")).toContainText("working", {
      timeout: 20_000,
    });

    // The other device stops it. It still cleans up, so no device calls it over yet.
    await theirs.getByTestId("code-run-stop").click();
    await expect(theirs.getByText("Stopping…")).toBeVisible();
    await expect(theirs.getByTestId("code-run-output")).toContainText("cleaning");
    await shot(other, "code-run-stopping-390");
    for (const card of [mine, theirs]) {
      await expect(card.getByText(/exit 3/)).toBeVisible({ timeout: 20_000 });
      await expect(card.getByTestId("code-run-output")).toContainText("clean");
    }

    const sleeping = await runNext(page, 1, "click");
    await expect(sleeping.getByTestId("code-run-stop")).toBeVisible({ timeout: 20_000 });
    const asked: string[] = [];
    page.once("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await sleeping.getByTestId("code-run-close").click();
    expect(asked[0]).toContain("It is still running");
    await expect(sleeping.getByTestId("code-run-stop")).toBeVisible();
    page.once("dialog", (dialog) => void dialog.accept());
    await sleeping.getByTestId("code-run-close").click();
    await expect(page.getByTestId("code-run-card")).toHaveCount(1);
  } finally {
    await other.close();
    await agent.cleanup();
  }
});

test("a run's terminal is clean, and goes back into the chat after a pop-out", async ({ page }) => {
  const agent = await openCommandsChat(page, "run-pop-out-", ["```bash", "echo hello-run", "```"]);
  try {
    const card = await runNext(page, 0, "click");
    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await card.getByTestId("code-run-open-terminal").click();
    const drawer = page.getByTestId("terminal-drawer-pop-out");
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: test.info().outputPath("code-run-clean-terminal-390.png") });

    await drawer.click();
    await page.getByTestId("workspace-tab-switcher-trigger").click();
    await page.locator('[data-testid^="workspace-tab-menu-terminal"]:visible').first().click();
    await page.locator('[data-testid$="-move-into-chat"]:visible').click();
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("workspace-tab-switcher-trigger")).toHaveCount(0);
  } finally {
    await agent.cleanup();
  }
});

test("the terminal key moves the keyboard from a half message into the terminal", async ({
  page,
}) => {
  const agent = await openSeededChat(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await composerLocator(page).click();
    await page.keyboard.type("tell me");
    await page.keyboard.press("Control+Backquote");
    await expect(terminalInput(page)).toBeFocused({ timeout: 20_000 });
    await page.keyboard.type("echo in-$((40+2))-terminal");
    await page.keyboard.press("Enter");
    await expectTerminalBufferLine(page, "in-42-terminal");
    await expectComposerText(page, "tell me");

    // Back to the message, and into the terminal that is open already.
    await composerLocator(page).click();
    await page.keyboard.press("Control+Backquote");
    await expect(terminalInput(page)).toBeFocused();
    await page.keyboard.press("Control+Backquote");
    await expectComposerFocused(page);
  } finally {
    await agent.cleanup();
  }
});

test("shows a full-screen program's screen and its prompt", async ({ page }) => {
  const agent = await openSeededChat(page);
  try {
    await page.getByTestId("code-block-run").nth(3).click();
    await page.getByTestId("code-run-confirm").click();

    const card = page.getByTestId("code-run-card");
    await expect(card.getByTestId("code-run-full-screen")).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText("Password:");
    const answer = card.getByTestId("code-run-answer");
    await expect(answer).toHaveAttribute("type", "password");
    await shot(page, "code-run-full-screen-390");
    await answer.fill(SECRET);
    await answer.press("Enter");

    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText(`screen=${SECRET.length}`);
    await expect(card.getByTestId("code-run-full-screen")).toHaveCount(0);
  } finally {
    await agent.cleanup();
  }
});

test("masks the answer while the command reads with echo off, whatever its prompt says", async ({
  page,
}) => {
  const agent = await openSeededChat(page);
  try {
    await page.getByTestId("code-block-run").nth(6).click();
    await page.getByTestId("code-run-confirm").click();

    // The host reads the pty: a visible read stays plain though its prompt says "password:".
    const card = page.getByTestId("code-run-card");
    await expect(card.getByTestId("code-run-output")).toContainText("type a hint:", {
      timeout: 20_000,
    });
    const hint = card.getByTestId("code-run-answer");
    await expect(hint).not.toHaveAttribute("type", "password");
    await hint.fill("blue");
    await card.getByTestId("code-run-answer-send").click();

    // An echo-off read is masked though its prompt never says password, with no label.
    await expect(card.getByTestId("code-run-output")).toContainText("2FA key:", {
      timeout: 20_000,
    });
    const key = card.getByTestId("code-run-answer");
    await expect(key).toHaveAttribute("type", "password");
    await expect(card.getByText("Password", { exact: true })).toHaveCount(0);
    await shot(page, "code-run-echo-off-390");
    await key.fill(SECRET);
    await key.press("Enter");

    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText(
      `hint=blue key=${SECRET.length}`,
    );
    await expect(card).not.toContainText(SECRET);
    const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
    expect(stored).not.toContain(SECRET);
  } finally {
    await agent.cleanup();
  }
});

test("masks an answer the question calls hidden when sudo's own pty hides the echo flag", async ({
  page,
}) => {
  const agent = await openSeededChat(page);
  try {
    await page.getByTestId("code-block-run").last().click();
    await page.getByTestId("code-run-confirm").click();

    const card = page.getByTestId("code-run-card");
    await expect(card.getByTestId("code-run-output")).toContainText("(hidden):", {
      timeout: 20_000,
    });
    const key = card.getByTestId("code-run-answer");
    await expect(key).toHaveAttribute("type", "password");
    await key.fill(SECRET);
    await shot(page, "code-run-hidden-in-own-pty-390");
    await key.press("Enter");

    await expect(card.getByTestId("code-run-output")).toContainText(`key=${SECRET.length}`, {
      timeout: 20_000,
    });
    await expect(card).not.toContainText(SECRET);
  } finally {
    await agent.cleanup();
  }
});

const SIZES = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1440, height: 900 },
];

/**
 * The same moment at phone, tablet and desktop width, light and dark. A new layout mounts the chat
 * again, so `reopen` brings back what only that mount had open.
 */
async function shotEverySize(page: Page, name: string, reopen = async () => {}) {
  const viewport = page.viewportSize();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await reopen();
      // The chips measure themselves again after the window changes.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      await page.screenshot({
        path: test.info().outputPath(`${name}-${size.width}-${colorScheme}.png`),
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (viewport) await page.setViewportSize(viewport);
  await reopen();
}

/** A card found again after a remount is folded to its status line. */
async function unfold(card: Locator) {
  const send = card.getByTestId("code-run-send");
  await expect(async () => {
    if (!(await send.isVisible())) {
      await card.getByTestId("code-run-status").click({ timeout: 2_000 });
    }
    await expect(send).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

async function unfoldBubble(page: Page) {
  const command = page.getByTestId("todo-run-command");
  await expect(async () => {
    if (!(await command.isVisible())) {
      await page.getByTestId("todo-run-output-toggle").click({ timeout: 2_000 });
    }
    await expect(command).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

async function openChip(page: Page, label: string) {
  const command = page.getByTestId("run-result-command");
  await expect(async () => {
    if (!(await command.isVisible())) {
      await chipOf(page, label)
        .getByRole("button", { name: `Open ${label} output`, exact: true })
        .click({ timeout: 2_000 });
    }
    await expect(command).toBeInViewport({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

async function expectWhole(text: Locator) {
  await expect(text).toBeInViewport({ ratio: 1 });
  // The line measures itself once more after a chip joins it.
  await expect
    .poll(() =>
      text.evaluate((node) => `${node.textContent} cut by ${node.scrollWidth - node.clientWidth}`),
    )
    .toMatch(/cut by [01]$/);
}

const chipOf = (page: Page, label: string) => page.getByTestId(`composer-run-result-${label}`);

/** A chat whose reply holds these commands, each in its own fence. */
async function openCommandsChat(page: Page, repoPrefix: string, reply: string[], viewport = PHONE) {
  const agent = await seedMockAgentWorkspace({
    repoPrefix,
    title: "Run output",
    initialPrompt: "Show the commands.",
    featureValues: { mockAssistantResponses: [reply.join("\n"), "Noted.", "Noted."] },
  });
  await agent.client.waitForFinish(agent.agentId, 30_000);
  await page.setViewportSize(viewport);
  await openAgentRoute(page, agent);
  return agent;
}

/** Runs the chat's next block; returns its card. A `command` is run with the mouse. */
async function runNext(page: Page, index: number, press: "tap" | "click", command?: string) {
  const run = page.getByTestId("code-block-run");
  const card = page.getByTestId("code-run-card").nth(index);
  if (command) {
    // With a mouse every block keeps its button and shows it under the pointer, and a new chip
    // moves the chat away from the pointer.
    await expect(async () => {
      await page.getByText(command, { exact: true }).first().hover({ timeout: 2_000 });
      await run.nth(index).click({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  } else {
    await run.first()[press]();
  }
  await card.getByTestId("code-run-confirm")[press]();
  return card;
}

test.describe("send output to agent on a phone", () => {
  test.describe.configure({ timeout: 180_000 });
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test("waits as a chip beside a C chip, opens, and goes with no words typed", async ({ page }) => {
    const folder = await mkdtemp(path.join(tmpdir(), "run-output-"));
    const program = path.join(folder, "type-login-for-the-control-room-shop");
    await writeFile(program, 'echo "signed in as $1"\n', { mode: 0o755 });
    const command = `${program} agentvault --mode=code`;
    const label = "type-login-for-the-control-room-shop ag…";
    const agent = await openCommandsChat(page, "run-output-phone-", [
      "C7: prints a hello line",
      "```bash",
      "echo hello-from-c7",
      "```",
      "",
      "Then sign in:",
      "",
      "```bash",
      command,
      "```",
    ]);
    try {
      const first = await runNext(page, 0, "tap");
      await expect(first.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
      const send = first.getByTestId("code-run-send");
      await expect(send).toHaveText("Send output to agent");
      await shotEverySize(page, "run-output-card-before", () => unfold(first));
      await send.tap();
      // The chat gave this command a number, so it goes by it.
      await expect(chipOf(page, "C7")).toContainText("C7 · exit 0");
      await expect(send).toHaveText("Added to your message");
      await expect(send).toBeDisabled();
      await expectComposerText(page, "");
      await expect(composerLocator(page)).not.toBeFocused();

      const second = await runNext(page, 1, "tap");
      await expect(second.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
      await second.getByTestId("code-run-send").tap();
      const chip = chipOf(page, label);
      await expect(chip).toContainText("· exit 0");
      await shotEverySize(page, "run-output-chips", async () => {
        await unfold(first);
        await unfold(second);
      });
      // The name is cut, the ending is not, and the C chip beside it stays whole.
      for (const ending of [
        chip.getByText("· exit 0"),
        chipOf(page, "C7").getByText("· exit 0"),
        chipOf(page, "C7").getByText("C7", { exact: true }),
      ]) {
        await expectWhole(ending);
      }

      await chip.getByRole("button", { name: `Open ${label} output`, exact: true }).tap();
      await expect(page.getByTestId("run-result-command")).toHaveText(command);
      await expect(page.getByTestId("run-result-output")).toHaveText("signed in as agentvault");
      await expect(page.getByTestId("run-result-output")).toBeInViewport();
      await shotEverySize(page, "run-output-sheet", () => openChip(page, label));
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("run-result-sheet")).toHaveCount(0);
      await unfold(first);
      await unfold(second);

      // ✕ gives the card its button back.
      await chipOf(page, "C7").getByRole("button", { name: "Remove C7 result", exact: true }).tap();
      await expect(chipOf(page, "C7")).toHaveCount(0, { timeout: 30_000 });
      await expect(send).toHaveText("Send output to agent");

      await page.getByRole("button", { name: "Send message", exact: true }).tap();
      await expect(chip).toHaveCount(0, { timeout: 30_000 });
      await expect(second.getByTestId("code-run-send")).toHaveText("Send output to agent");
      const toggle = page.getByTestId("todo-run-output-toggle");
      await expect(toggle).toHaveText(`${label} · exit 0 · 1 line`, { timeout: 30_000 });
      await expect(page.getByTestId("todo-run-command")).toHaveCount(0);
      await shotEverySize(page, "run-output-bubble");
      await toggle.tap();
      await expect(page.getByTestId("todo-run-command")).toHaveText(command);
      await expect(page.getByTestId("todo-run-output")).toHaveText("signed in as agentvault");
      await shotEverySize(page, "run-output-bubble-open", () => unfoldBubble(page));
    } finally {
      await agent.cleanup();
      await rm(folder, { recursive: true, force: true });
    }
  });
});

test.describe("taking a piece of the output on a phone", () => {
  test.describe.configure({ timeout: 180_000 });
  const phone = { width: 360, height: 792 };
  test.use({ viewport: phone, isMobile: true, hasTouch: true });

  test("copies only the code, only the address or only a line", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    // The app's own text sizes for phones.
    await page.addInitScript(
      (value) => localStorage.setItem("@paseo:app-settings", JSON.stringify(value)),
      { uiBaseFontSize: 15, contentFontSize: 16 },
    );
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const agent = await openCommandsChat(
      page,
      "run-output-copy-",
      [
        "```bash",
        "echo 'First copy your one-time code: 3F8A-91BC'; echo 'Open https://example.com/login/device'; echo 'Signed in as agentvault'",
        "```",
        "",
        "```bash",
        "echo 'added 12 packages in 3s'",
        "```",
      ],
      phone,
    );
    try {
      const card = await runNext(page, 0, "tap");
      await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
      const code = card.getByTestId("code-run-copy-code");
      const link = card.getByTestId("code-run-copy-link");
      const select = card.getByTestId("code-run-select");
      const row = await card.getByTestId("code-run-output-actions").boundingBox();
      if (!row) throw new Error("Expected the row under the output");
      for (const button of [code, link, select]) {
        const box = await button.boundingBox();
        if (!box) throw new Error("Expected a button in the row");
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width + 1);
      }

      await expect(code).toHaveText("Copy 3F8A-91BC");
      await code.tap();
      await expect(code).toHaveText("Copied");
      expect(await clipboard()).toBe("3F8A-91BC");
      await link.tap();
      await expect.poll(clipboard).toBe("https://example.com/login/device");

      await select.tap();
      const lines = page.getByTestId("code-run-select-line");
      await expect(lines).toHaveCount(3);
      await expect(lines.last()).toBeInViewport({ ratio: 1 });
      expect((await lines.last().boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await lines.last().tap();
      await page.getByTestId("code-run-select-copy-line").tap();
      await expect.poll(clipboard).toBe("Signed in as agentvault");
      await page.keyboard.press("Escape");
      await expect(lines).toHaveCount(0);

      const plain = await runNext(page, 1, "tap");
      await expect(plain.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
      await expect(plain.getByTestId("code-run-select")).toBeVisible();
      await expect(plain.getByTestId("code-run-copy-code")).toHaveCount(0);
      await expect(plain.getByTestId("code-run-copy-link")).toHaveCount(0);
    } finally {
      await agent.cleanup();
    }
  });
});

test.describe("send output to agent", () => {
  test.describe.configure({ timeout: 180_000 });

  test("shows failed and stopped runs on two devices, and Enter sends them", async ({ page }) => {
    const agent = await openCommandsChat(
      page,
      "run-output-desktop-",
      [
        "```bash",
        "ls /no-such-folder",
        "```",
        "",
        "```bash",
        "sleep 300",
        "```",
        "",
        "C8: prints a line",
        "```bash",
        "echo eight; false",
        "```",
        "",
        "Left to do:",
        "- **You:** run C8 (prints a line)",
      ],
      { width: 1440, height: 900 },
    );
    const phone = await page.context().newPage();
    try {
      await phone.setViewportSize(PHONE);
      await openAgentRoute(phone, agent);

      const failed = await runNext(page, 0, "click", "ls /no-such-folder");
      await expect(failed.getByText(/exit 2/)).toBeVisible({ timeout: 20_000 });
      await failed.getByTestId("code-run-send").click();
      const stopped = await runNext(page, 1, "click", "sleep 300");
      await stopped.getByTestId("code-run-stop").click();
      await stopped.getByTestId("code-run-send").click({ timeout: 20_000 });
      for (const screen of [page, phone]) {
        await expect(chipOf(screen, "ls no-such-folder")).toContainText("· exit 2", {
          timeout: 30_000,
        });
        await expect(chipOf(screen, "sleep 300")).toContainText("· stopped", { timeout: 30_000 });
      }
      await shotEverySize(page, "run-output-failed-stopped", async () => {
        await unfold(failed);
        await unfold(stopped);
      });

      // A to-do's run puts its own chip there, so its card needs no tap and adds no second one.
      const todo = await runNext(page, 2, "click", "echo eight; false");
      await expect(todo.getByTestId("code-run-send")).toHaveText("Added to your message", {
        timeout: 30_000,
      });
      await expect(chipOf(page, "C8")).toHaveCount(1);
      await expect(chipOf(page, "C8")).toContainText("C8 · exit 1");
      // Three chips on a phone: every one still shows, with its ✕ in reach.
      await expect(chipOf(phone, "C8")).toHaveCount(1, { timeout: 30_000 });
      for (const label of ["ls no-such-folder", "sleep 300", "C8"]) {
        await expect(
          chipOf(phone, label).getByRole("button", { name: `Remove ${label} result`, exact: true }),
        ).toBeInViewport({ ratio: 1 });
      }
      await expectWhole(chipOf(phone, "C8").getByText("C8", { exact: true }));
      await shotEverySize(phone, "run-output-three");

      // ✕ on the phone gives the desktop card its button back.
      await chipOf(phone, "ls no-such-folder")
        .getByRole("button", { name: "Remove ls no-such-folder result", exact: true })
        .click();
      await expect(chipOf(page, "ls no-such-folder")).toHaveCount(0, { timeout: 30_000 });
      await expect(failed.getByTestId("code-run-send")).toHaveText("Send output to agent");

      await composerLocator(page).press("Enter");
      for (const screen of [page, phone]) {
        await expect(chipOf(screen, "C8")).toHaveCount(0, { timeout: 30_000 });
        await expect(screen.getByTestId("todo-run-output-toggle")).toHaveCount(2, {
          timeout: 30_000,
        });
      }
      await expect(page.getByTestId("todo-run-output-toggle").last()).toHaveText(
        "C8 · exit 1 · 1 line",
      );
      await shotEverySize(page, "run-output-bubble-failed");
    } finally {
      await phone.close();
      await agent.cleanup();
    }
  });

  test("keeps Stop beside Send while the agent works, and queues with no words", async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    const agent = await startRunningMockAgent(page, {
      prefix: "run-output-busy-",
      model: "one-minute-stream",
      prompt: "Work for a minute.",
    });
    const add = (command: string) =>
      agent.client.addAgentRunResult({
        agentId: agent.agentId,
        command,
        exitCode: 0,
        runId: randomUUID(),
        lines: ["ok"],
      });
    try {
      await add("uptime");
      await expect(chipOf(page, "uptime")).toContainText("uptime · exit 0", { timeout: 30_000 });
      const send = page.getByRole("button", { name: /^Send and (steer|interrupt)$/ });
      await expect(send).toBeEnabled();
      await expect(agentStopButton(page).first()).toBeVisible();
      await shotEverySize(page, "run-output-busy");
      await fillComposerDraft(page, "a word");
      await expect(agentStopButton(page)).toHaveCount(0);
      await fillComposerDraft(page, "");

      // Send goes to the running turn; this one waits in the queue.
      await page.setViewportSize({ width: 1280, height: 900 });
      await composerLocator(page).press("Control+Enter");
      await expect(chipOf(page, "uptime")).toHaveCount(0, { timeout: 30_000 });
      await expect(queuePill(page)).toHaveText("Next: uptime · exit 0");
      await page.screenshot({ path: test.info().outputPath("run-output-queued.png") });

      // Edit gives the chip back, and a picture keeps its number and its place in the text.
      const picture = page.getByTestId("composer-image-attachment-pill");
      await expectHostHasQueued(page, "uptime · exit 0");
      await editQueuedMessage(page, "uptime · exit 0");
      await expect(chipOf(page, "uptime")).toBeVisible({ timeout: 30_000 });
      await expectComposerText(page, "");
      await attachComposerTestImage(page);
      await expect(picture).toContainText("#1");
      // Editing a queued message makes plain Enter put it back in the queue.
      await composerLocator(page).press("Enter");
      await expect(picture).toHaveCount(0);
      await expect(chipOf(page, "uptime")).toHaveCount(0, { timeout: 30_000 });
      await expectHostHasQueued(page, "uptime · exit 0");
      await editQueuedMessage(page, "uptime · exit 0");
      await expect(chipOf(page, "uptime")).toBeVisible({ timeout: 30_000 });
      await expect(picture).toContainText("#1");
      await expectComposerText(page, /^\[Image #1\]\s*$/);
      await shotEverySize(page, "queued-edit-chips");
      // The edit outlives every new layout: Enter still means the queue, not the running turn.
      await composerLocator(page).press("Enter");
      await expect(chipOf(page, "uptime")).toHaveCount(0, { timeout: 30_000 });
      await expectHostHasQueued(page, "uptime · exit 0");
      await add("whoami");
      await expect(chipOf(page, "whoami")).toBeVisible({ timeout: 30_000 });
      await send.click();
      await expect(chipOf(page, "whoami")).toHaveCount(0, { timeout: 30_000 });
      await expect(
        page.getByTestId("todo-run-output-toggle").filter({ hasText: "whoami · exit 0" }),
      ).toBeVisible({ timeout: 30_000 });
    } finally {
      await agent.cleanup();
    }
  });

  test("a run on another host waits on the chat's own host and names the log's place", async ({
    page,
  }) => {
    const host = await startIsolatedHostDaemon(
      `srv_run_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    );
    const folder = await mkdtemp(path.join(tmpdir(), "run-output-host-"));
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "run-output-host-",
      title: "Run output elsewhere",
      initialPrompt: "Show the command.",
      featureValues: {
        mockAssistantResponse: [
          `\`\`\`bash host=${host.serverId} cwd=${folder}`,
          "pwd",
          "```",
        ].join("\n"),
      },
    });
    try {
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await page.setViewportSize(PHONE);
      await openAgentRoute(page, agent);
      await addConnectedHostAndReload(page, {
        serverId: host.serverId,
        label: "Second box",
        port: host.port,
      });
      const card = await runNext(page, 0, "click");
      await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 30_000 });
      await card.getByTestId("code-run-send").click();
      await expect(chipOf(page, "pwd")).toContainText("pwd · exit 0", { timeout: 30_000 });
      await chipOf(page, "pwd")
        .getByRole("button", { name: "Open pwd output", exact: true })
        .click();
      await expect(page.getByTestId("run-result-output")).toHaveText(folder);
      await expect(page.getByText(/^Full log on /)).toContainText(
        path.join(host.paseoHome, "command-runs", "pwd-"),
      );
    } finally {
      await agent.cleanup();
      await host.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
});

/** Starts the several-questions fence and waits for its first question. */
async function startQuestions(page: Page) {
  const card = page.getByTestId("code-run-card");
  await page.getByTestId("code-run-confirm").click();
  await expect(card.getByTestId("code-run-output")).toContainText("Website:", { timeout: 20_000 });
  return card;
}

async function answerPassword(page: Page) {
  const card = page.getByTestId("code-run-card");
  const password = card.getByTestId("code-run-answer");
  await expect(password).toHaveAttribute("type", "password", { timeout: 20_000 });
  await password.fill(SECRET);
  await password.press("Enter");
  await expect(card.getByTestId("code-run-output")).toContainText("Notes (an empty line ends", {
    timeout: 20_000,
  });
  await expect(password).not.toHaveAttribute("type", "password");
}

test("copies and opens an address longer than the terminal is wide", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await context.route("https://example.com/**", (route) => route.fulfill({ body: "signed in" }));
  const address = `https://example.com/sign-in?state=${"a".repeat(400)}&end=1`;
  const agent = await openSeededChat(page);
  try {
    await page.getByTestId("code-block-run").nth(7).click();
    await page.getByTestId("code-run-confirm").click();
    const card = page.getByTestId("code-run-card");
    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    const link = card.getByTestId("code-run-output-link");
    await expect(link).toHaveText(address);
    await shot(page, "code-run-link-390");

    await card.getByTestId("code-run-copy-output").click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(`Open ${address}`);

    // Selecting it to copy a part must not leave the chat.
    await link.selectText();
    await link.click({ modifiers: ["Shift"] });
    expect(context.pages()).toHaveLength(1);

    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    const opened = context.waitForEvent("page");
    await link.click();
    expect((await opened).url()).toBe(address);
  } finally {
    await agent.cleanup();
  }
});

test("sends several lines from the answer box with Shift+Enter on desktop", async ({ page }) => {
  const agent = await openSeededChat(page, { width: 1280, height: 900 });
  try {
    await page.getByText("printf 'Website: '", { exact: false }).first().hover();
    await page.getByTestId("code-block-run").nth(4).click();
    const card = await startQuestions(page);
    const website = card.getByTestId("code-run-answer");
    await website.fill("example.com");
    await website.press("Enter");
    await answerPassword(page);

    const notes = card.getByTestId("code-run-answer");
    const oneLine = await notes.boundingBox();
    await notes.pressSequentially("first note");
    await notes.press("Shift+Enter");
    await notes.pressSequentially("second note");
    await notes.press("Shift+Enter");
    await expect(notes).toHaveValue("first note\nsecond note\n");
    const threeLines = await notes.boundingBox();
    expect(threeLines!.height).toBeGreaterThan(oneLine!.height * 2);
    await expectAnswerFillsRow(card);
    await shot(page, "code-run-multiline-desktop");
    await notes.press("Enter");

    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText(
      `site=[example.com] pass=${SECRET.length} notes=2`,
    );
    // Nothing typed into the box is kept on the device.
    const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain("second note");
  } finally {
    await agent.cleanup();
  }
});

test("Enter starts a new line on a phone and Send sends every line", async ({ page }) => {
  const agent = await openSeededChat(page);
  try {
    await page.getByTestId("code-block-run").nth(4).click();
    const card = await startQuestions(page);
    // An empty box still sends one Enter: the website stays empty and the next question comes.
    await card.getByTestId("code-run-answer-send").click();
    await answerPassword(page);

    const notes = card.getByTestId("code-run-answer");
    await notes.click();
    await notes.pressSequentially("first note");
    await notes.press("Enter");
    await notes.pressSequentially("second note");
    await notes.press("Enter");
    await expect(notes).toHaveValue("first note\nsecond note\n");
    await expectAnswerFillsRow(card);
    await shot(page, "code-run-multiline-390");
    await card.getByTestId("code-run-answer-send").click();

    await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId("code-run-output")).toContainText(
      `site=[] pass=${SECRET.length} notes=2`,
    );
  } finally {
    await agent.cleanup();
  }
});

test("runs a host= fence in a hidden workspace and opens its terminal", async ({ page }) => {
  const serverId = getServerId();
  const folder = await mkdtemp(path.join(tmpdir(), "code-run-host-"));
  const fence = (cwd: string, command: string) =>
    [`\`\`\`bash host=${serverId} cwd=${cwd}`, command, "```"].join("\n");
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "code-run-host-chat-",
    title: "Code run host",
    initialPrompt: "Show the commands.",
    featureValues: {
      mockAssistantResponse: [
        fence(`${folder}-missing`, "pwd"),
        fence(folder, 'echo "ran in $PWD"'),
        fence(folder, 'echo "again in $PWD"'),
      ].join("\n\n"),
    },
  });
  const hiddenWorkspaces = async () =>
    (await agent.client.fetchWorkspaces({ includeBackground: true })).entries.filter(
      (entry) => entry.workspaceDirectory === folder,
    );
  try {
    await agent.client.waitForAgentUpsert(
      agent.agentId,
      (snapshot) => snapshot.status === "idle",
      30_000,
    );
    await page.setViewportSize(PHONE);
    await openAgentRoute(page, agent);
    const runButtons = page.getByTestId("code-block-run");
    await expect(runButtons).toHaveCount(3);
    const cards = page.getByTestId("code-run-card");

    // A folder the host cannot open: the card says why and nothing runs anywhere else.
    await runButtons.first().click();
    await cards.nth(0).getByTestId("code-run-confirm").click();
    await expect(cards.nth(0).getByTestId("code-run-start-failed")).toContainText(
      "Unable to open a workspace on",
    );
    await expect(cards.nth(0).getByTestId("code-run-start-failed")).toContainText(
      "Directory not found",
    );
    await expect(cards.nth(0).getByTestId("code-run-status")).toHaveCount(0);

    // The first run opens one hidden workspace at the folder.
    await runButtons.first().click();
    await expect(cards.nth(1).getByTestId("code-run-where")).toContainText(path.basename(folder));
    await cards.nth(1).getByTestId("code-run-confirm").click();
    await expect(cards.nth(1).getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(cards.nth(1).getByTestId("code-run-output")).toContainText(`ran in ${folder}`);
    const [hidden, ...extra] = await hiddenWorkspaces();
    expect(hidden?.background).toBe(true);
    expect(extra).toEqual([]);
    await cards.nth(1).scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("code-run-host-390.png") });

    // The next run in that folder reuses it.
    await runButtons.first().click();
    await cards.nth(2).getByTestId("code-run-confirm").click();
    await expect(cards.nth(2).getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
    await expect(cards.nth(2).getByTestId("code-run-output")).toContainText(`again in ${folder}`);
    expect((await hiddenWorkspaces()).map((entry) => entry.id)).toEqual([hidden!.id]);

    // Hidden means no sidebar row, while the chat's own workspace keeps one.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(
      page.getByTestId(`sidebar-workspace-row-${serverId}:${agent.workspaceId}`),
    ).toBeVisible();
    await expect(page.getByTestId(`sidebar-workspace-row-${serverId}:${hidden!.id}`)).toHaveCount(
      0,
    );

    await cards.nth(1).getByTestId("code-run-open-terminal").click();
    await expect(page).toHaveURL(new RegExp(hidden!.id));
    await expect(page.locator('[data-testid="terminal-surface"]:visible').first()).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({ path: test.info().outputPath("code-run-host-terminal.png") });
  } finally {
    // Removing the project, not only archiving the workspace: the page opened that project, so
    // no seed client owns it, and left behind it crowds the next spec's sidebar on this worker.
    for (const entry of await hiddenWorkspaces()) await agent.client.removeProject(entry.projectId);
    await agent.cleanup();
    await rm(folder, { recursive: true, force: true });
  }
});
