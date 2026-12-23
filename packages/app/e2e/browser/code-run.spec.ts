import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { composerLocator, expectComposerText } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";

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
    // Two untagged commands, four sh and two bash; the output block and the ts fence get no Run.
    await expect(runButtons).toHaveCount(8);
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
    const composer = composerLocator(page);
    await expectComposerText(page, /\$ echo "hello from[\s\S]*Exit status 0/);
    await expect(composer).toBeFocused();

    // A success found on return opens folded to its status line.
    await page.reload();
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
