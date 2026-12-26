import { buildSchedulesRoute } from "../../src/utils/host-routes";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { runCommandCenterItem } from "../support/helpers/command-center";
import {
  composerLocator,
  expectComposerFocused,
  expectComposerText,
} from "../support/helpers/composer";
import { openFileExplorer, openFileFromExplorer } from "../support/helpers/file-explorer";
import { clickNewTerminal } from "../support/helpers/launcher";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

/** Opens a box from the chat's own menu, the way a mouse does. */
async function chooseFromChatMenu(page: Page, row: string): Promise<void> {
  await page.getByTestId("workspace-header-menu-trigger").filter({ visible: true }).click();
  await page.getByTestId(row).click();
}

test.describe("Words typed right after a box closes or opens", () => {
  let session: MockAgentWorkspace;

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    session = await seedMockAgentWorkspace({
      repoPrefix: "typed-words-stay-",
      title: "Food scan",
      initialPrompt: "Prepare a chat to type in.",
    });
    await openAgentRoute(page, session);
    await expect(composerLocator(page)).toBeEditable({ timeout: 30_000 });
  });

  test.afterEach(async () => {
    await session.cleanup();
  });

  test("go to the message box when the menu row that opened the box is gone", async ({ page }) => {
    const box = composerLocator(page);
    await box.fill("half");
    let typed = "half";

    const boxes = [
      { open: () => chooseFromChatMenu(page, "workspace-header-rename-chat"), name: "Rename chat" },
      {
        open: () => chooseFromChatMenu(page, "workspace-header-own-messages"),
        name: "Your messages",
      },
      {
        open: () => runCommandCenterItem(page, "Keyboard shortcuts"),
        name: "Shortcuts",
      },
    ];
    for (const { open, name } of boxes) {
      await open();
      await expect(page.getByText(name, { exact: true }).filter({ visible: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByText(name, { exact: true }).filter({ visible: true })).toHaveCount(0);
      await expect(box).toBeFocused();
      await page.keyboard.type(` ${name}`);
      typed += ` ${name}`;
      await expectComposerText(box, typed);
    }
  });

  test("go to the By the way box when the menu opens it", async ({ page }) => {
    await chooseFromChatMenu(page, "workspace-header-by-the-way");
    const reply = page.getByTestId("btw-reply-input");
    await expect(reply).toBeFocused({ timeout: 30_000 });
    await page.keyboard.type("why is it slow?");
    await expect(reply).toHaveValue("why is it slow?");
    await expectComposerText(composerLocator(page), "");
    await page.screenshot({ path: test.info().outputPath("by-the-way-cursor.png") });
  });

  test("go after the words that came from another device", async ({ page }) => {
    const box = composerLocator(page);
    await box.focus();
    // The other device sends its words in pieces while he types them.
    for (const text of ["Wor", "Words fr", "Words from the phone"]) {
      await session.client.setAgentDraft({
        agentId: session.agentId,
        text,
        attachments: [],
        updatedAt: Date.now(),
        baseRevision: null,
      });
      await expectComposerText(box, text, { timeout: 30_000 });
    }
    await page.keyboard.type(" and the Mac");
    await expectComposerText(box, "Words from the phone and the Mac");
  });
});

test("Escape asks before it throws away a typed schedule", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const session = await seedMockAgentWorkspace({ repoPrefix: "typed-schedule-", title: "Plan" });
  try {
    await gotoAppShell(page);
    await page.goto(buildSchedulesRoute());
    await page.getByTestId("schedules-empty-new").click({ timeout: 30_000 });
    const sheet = page.getByTestId("schedule-form-sheet");
    const prompt = page.getByTestId("schedule-prompt-input");
    await prompt.fill("Check the backups every morning");

    let answer: "dismiss" | "accept" = "dismiss";
    const asked: string[] = [];
    page.on("dialog", async (dialog) => {
      asked.push(dialog.message());
      await dialog[answer]();
    });
    await page.keyboard.press("Escape");
    await expect.poll(() => asked.length).toBe(1);
    await expect(prompt).toHaveValue("Check the backups every morning");
    await expect(prompt).toBeFocused();

    answer = "accept";
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect(asked).toHaveLength(2);

    await page.getByTestId("schedules-empty-new").click();
    await expect(prompt).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect(asked).toHaveLength(2);
  } finally {
    await session.cleanup();
  }
});

test("the message box shortcut goes to the chat from a file, a new tab and a terminal", async ({
  page,
}) => {
  // A terminal keeps Ctrl+L for itself, so its case needs the Mac's Cmd+L.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
  });
  const session = await seedMockAgentWorkspace({
    repoPrefix: "message-box-anywhere-",
    title: "Message box from anywhere",
  });
  const otherTabs: Array<[string, () => Promise<void>]> = [
    [
      "file",
      async () => {
        await openFileExplorer(page);
        await openFileFromExplorer(page, "README.md");
      },
    ],
    ["new tab", () => page.keyboard.press("Meta+t")],
    ["terminal", () => clickNewTerminal(page)],
  ];
  try {
    await openAgentRoute(page, session);
    await expectComposerFocused(page);
    for (const [name, open] of otherTabs) {
      await test.step(name, async () => {
        await open();
        await expect(composerLocator(page)).not.toBeVisible();
        // The Command Center keeps the key while it is open, and leaves him on this tab.
        await page.keyboard.press("Meta+k");
        await expect(page.getByTestId("command-center-panel")).toBeVisible();
        await page.keyboard.press("Meta+l");
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("command-center-panel")).not.toBeVisible();
        await page.waitForTimeout(700);
        await expect(composerLocator(page)).not.toBeVisible();

        await page.keyboard.press("Meta+l");
        await expectComposerFocused(page);
      });
    }
    await page.keyboard.type("Typed at once");
    await expectComposerText(page, "Typed at once");
  } finally {
    await session.cleanup();
  }
});
