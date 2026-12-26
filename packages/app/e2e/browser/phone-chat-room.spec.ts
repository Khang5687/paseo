import { expect, test, type Page } from "../support/fixtures";
import {
  attachFileFromMenu,
  composerLocator,
  expectComposerText,
  expectComposerVisible,
} from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { seedRunningSubagent } from "../support/helpers/subagents";

const PHONE = { width: 390, height: 844 };
const TURNS = 4;

function textFile(index: number) {
  return {
    name: `note-${index}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from(`note ${index}\n`),
  };
}

async function scrollChatToTop(page: Page): Promise<void> {
  const scroll = page.locator('[data-testid="agent-chat-scroll"]:visible').first();
  await scroll.hover();
  await page.mouse.wheel(0, -20_000);
  await scroll.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error("Chat scroll is not an HTMLElement");
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
}

async function bottomOf(page: Page, testId: string): Promise<number> {
  const box = await page.getByTestId(testId).first().boundingBox();
  if (!box) throw new Error(`${testId} has no box`);
  return box.y + box.height;
}

/**
 * The photo editor is native only, so the web build has no Show me. This gives the page the phone's,
 * in Metro's bundle and in the exported app, where the constant is a minified getter.
 */
async function usePhonePhotoEditor(page: Page): Promise<void> {
  await page.route(
    /\.bundle(\?|$)|\/_expo\/static\/js\/web\/index-[a-f0-9]+\.js/,
    async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      await route.fulfill({
        response,
        body: body
          .replace(/photoEditorAvailable = false/g, "photoEditorAvailable = true")
          .replace(
            /("photoEditorAvailable",\{enumerable:!0,get:function\(\)\{return )[\w$]+/g,
            "$1!0",
          ),
      });
    },
  );
}

test.describe("with a finger", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test("a slow second tap on + does not send Show me", async ({ page }) => {
    test.setTimeout(120_000);
    await usePhonePhotoEditor(page);
    const workspace = await seedMockAgentWorkspace({
      repoPrefix: "phone-show-me-",
      title: "Phone show me",
      initialPrompt: "Build it.",
      featureValues: { mockAssistantResponses: ["The build is ready.", "Here it is."] },
    });
    try {
      await workspace.client.waitForFinish(workspace.agentId, 30_000);
      await openAgentRoute(page, workspace);
      await expectComposerVisible(page);
      const plus = page
        .getByTestId("message-input-attach-button")
        .filter({ visible: true })
        .first();
      const showMe = page.getByTestId("message-input-attachment-menu-item-show-me");
      const cdp = await page.context().newCDPSession(page);

      for (const bottom of [0, 24, 34]) {
        await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom } });
        await expect(plus).toBeVisible();
        const button = (await plus.boundingBox())!;
        const touchTop = button.y + button.height / 2 - Math.max(44, button.height) / 2;
        await plus.tap();
        await expect(showMe).toBeVisible();
        await expect
          .poll(() => bottomOf(page, "message-input-attachment-menu-item-show-me"), {
            message: `Show me is clear of + with ${bottom} px of safe area`,
          })
          .toBeLessThanOrEqual(touchTop);
        await page.touchscreen.tap(PHONE.width / 2, 100);
        await expect(showMe).toHaveCount(0);
      }

      const button = (await plus.boundingBox())!;
      const [x, y] = [button.x + button.width / 2, button.y + button.height / 2];
      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(450);
      await page.touchscreen.tap(x, y);
      await expect(showMe).toHaveCount(0);
      const ask = page.getByText("Take a screenshot of what you built and send it.", {
        exact: false,
      });
      await expect(ask).toHaveCount(0);

      // The same row still sends when you mean it, and keeps what you typed.
      await composerLocator(page).fill("half a thought");
      await plus.tap();
      await showMe.tap();
      await expect(ask).toBeVisible();
      await expectComposerText(page, "half a thought");
    } finally {
      // The app loads more of its code late, and a request still open at the end fails the test.
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await workspace.cleanup();
    }
  });
});

test("on a phone the composer leaves the chat its room", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  const shot = async (name: string) => {
    const path = testInfo.outputPath(`${name}.png`);
    await page.screenshot({ path });
    await testInfo.attach(name, { path, contentType: "image/png" });
  };
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "phone-chat-room-",
    title: "Phone chat room",
  });
  try {
    for (let turn = 0; turn < TURNS; turn += 1) {
      await workspace.client.sendAgentMessage(workspace.agentId, `phone turn ${turn}`);
      await workspace.client.waitForFinish(workspace.agentId, 15_000);
    }
    await seedRunningSubagent(
      { client: workspace.client, repoPath: workspace.cwd, workspaceId: workspace.workspaceId },
      { parentId: workspace.agentId, title: "Phone child" },
    );
    // A cleared draft leaves a snapshot, which is what "Restore draft" offers back.
    const typed = await workspace.client.setAgentDraft({
      agentId: workspace.agentId,
      text: "a draft long enough to keep in the history",
      attachments: [],
      updatedAt: Date.now(),
      baseRevision: null,
    });
    await workspace.client.setAgentDraft({
      agentId: workspace.agentId,
      text: "",
      attachments: [],
      updatedAt: Date.now() + 1,
      baseRevision: typed.state?.draft?.revision ?? null,
    });

    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: workspace.agentId });
    await expectComposerVisible(page);
    const line = page.getByTestId("composer-status-line");

    await test.step("the tracks and Restore draft share one line on the composer's edge", async () => {
      await expect(line).toContainText("1 working", { timeout: 15_000 });
      await expect(line.getByTestId("draft-history-trigger")).toBeVisible({ timeout: 15_000 });
      // Nothing floats over the transcript: the one track bar is the line's.
      await expect(page.getByTestId("composer-track-scroll")).toHaveCount(1);
      await expect(line.getByTestId("composer-track-scroll")).toHaveCount(1);
      const lineBox = await line.boundingBox();
      const inputBox = await composerLocator(page).boundingBox();
      expect(lineBox && inputBox).toBeTruthy();
      expect(lineBox!.height).toBeLessThanOrEqual(32);
      expect(lineBox!.y + lineBox!.height).toBeLessThanOrEqual(inputBox!.y);
      expect(await bottomOf(page, "agent-chat-scroll")).toBeLessThanOrEqual(lineBox!.y + 1);
      // Restore draft is only its icon here, so the tracks keep the rest of the line.
      const restore = line.getByTestId("draft-history-trigger");
      await expect(restore).toHaveAccessibleName("Restore draft");
      await expect(restore).toHaveText("");
      expect((await restore.boundingBox())!.width).toBeLessThanOrEqual(32);
      await shot("status-line");
    });

    const tray = page.getByTestId("composer-attachment-tray");
    const summary = tray.getByTestId("attachment-summary");
    const list = page.getByTestId("attachment-list");
    const listedFiles = list.getByTestId("composer-file-attachment-pill");

    await test.step("five files stay one line, one chip tall, above the text", async () => {
      for (let index = 1; index <= 5; index += 1) {
        await attachFileFromMenu(page, textFile(index));
        // Each file puts its inline token in the draft once it is attached.
        await expectComposerText(page, new RegExp(`\\[File #${index}\\]`), {
          timeout: 10_000,
        });
      }
      await expect(summary).toContainText("5 attachments", { timeout: 10_000 });
      const lineBox = await tray.getByTestId("attachment-line").boundingBox();
      const inputBox = await composerLocator(page).boundingBox();
      expect(lineBox && inputBox).toBeTruthy();
      expect(lineBox!.height).toBeLessThanOrEqual(30);
      expect(lineBox!.y + lineBox!.height).toBeLessThanOrEqual(inputBox!.y);
      await shot("attachment-summary");
    });

    await test.step("the summary lists each file, and removing down to one closes the list", async () => {
      await summary.click();
      await expect(listedFiles).toHaveCount(5);
      await shot("attachment-list");
      for (let remaining = 4; remaining >= 1; remaining -= 1) {
        await list.getByRole("button", { name: "Remove file attachment" }).first().click();
        if (remaining > 1) await expect(listedFiles).toHaveCount(remaining);
      }
      await expect(list).toHaveCount(0);
      await expect(summary).toHaveCount(0);
      await expect(tray.getByTestId("composer-file-attachment-pill")).toHaveCount(1);
    });

    await test.step("jump to latest is a corner arrow that counts new replies", async () => {
      const arrow = page.getByTestId("scroll-to-bottom-button");
      await scrollChatToTop(page);
      await expect(arrow).toBeVisible({ timeout: 10_000 });
      const arrowBox = await arrow.boundingBox();
      expect(arrowBox!.x).toBeGreaterThan(PHONE.width / 2);
      expect(arrowBox!.width).toBeLessThanOrEqual(44);
      await expect(page.getByTestId("scroll-to-bottom-count")).toHaveCount(0);

      await workspace.client.sendAgentMessage(workspace.agentId, "phone turn while reading");
      await workspace.client.waitForFinish(workspace.agentId, 15_000);
      await expect(page.getByTestId("scroll-to-bottom-count")).toHaveText("1", { timeout: 10_000 });
      await expect(arrow).toHaveAccessibleName("Scroll to bottom, 1 new");
      await shot("jump-arrow");

      await arrow.click();
      await expect(arrow).toHaveCount(0, { timeout: 10_000 });
    });
  } finally {
    await workspace.cleanup();
  }
});
