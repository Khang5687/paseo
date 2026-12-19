import { expect, test, type Page } from "../support/fixtures";
import {
  composerLocator,
  expectComposerText,
  expectComposerVisible,
  submitMessageWithButton,
} from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { expectWorkspaceTabVisible } from "../support/helpers/archive-tab";
import { closeSheet, sheetHeader } from "../support/helpers/sheet";

async function withReadyMockAgent(
  page: Page,
  options: { phone: boolean },
  run: () => Promise<void>,
): Promise<void> {
  const session = await seedMockAgentWorkspace({
    repoPrefix: "by-the-way-",
    title: "Food scan",
    initialPrompt: "Prepare a by-the-way test agent.",
  });
  try {
    await page.setViewportSize(
      options.phone ? { width: 390, height: 844 } : { width: 1400, height: 900 },
    );
    await openAgentRoute(page, session);
    // The phone layout has no tab row to wait on.
    if (!options.phone) await expectWorkspaceTabVisible(page, session.agentId);
    await expectComposerVisible(page);
    await run();
  } finally {
    await session.cleanup();
  }
}

async function sendFromComposer(page: Page, text: string): Promise<void> {
  const input = composerLocator(page);
  await expect(input).toBeEditable({ timeout: 30_000 });
  await input.fill(text);
  await input.press("Enter");
}

async function expectAnswered(page: Page, question: string): Promise<void> {
  const talk = page.getByTestId("btw-talk");
  await expect(talk.getByText(question, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("btw-answering")).toHaveCount(0, { timeout: 60_000 });
}

test.describe("By the way", () => {
  test("/btw asks a copy beside the chat and a follow-up reuses the same copy", async ({
    page,
  }) => {
    await withReadyMockAgent(page, { phone: false }, async () => {
      await sendFromComposer(page, "/btw why is the scan slow?");

      await expect(page.getByTestId("btw-panel")).toBeVisible({ timeout: 30_000 });
      await expectAnswered(page, "why is the scan slow?");
      await expectComposerText(page, "");
      await expect(page.getByTestId("btw-chip")).toContainText("1 topic");

      await page.getByTestId("btw-reply-input").fill("and the cache?");
      await page.getByTestId("btw-send").click();
      await expectAnswered(page, "and the cache?");
      await expect(page.getByTestId("btw-talk").getByText(/Fresh copy/)).toHaveCount(0);
      await expect(page.getByTestId("btw-meta")).toContainText("2 questions");

      await page.screenshot({ path: test.info().outputPath("by-the-way-wide.png") });
    });
  });

  test("on a phone the panel is a sheet that the chip reopens", async ({ page }) => {
    await withReadyMockAgent(page, { phone: true }, async () => {
      // On a phone Enter adds a line, so the question goes with a tap on Send.
      await submitMessageWithButton(page, "/btw what is left?");
      await expect(page.getByTestId("btw-panel")).toBeVisible({ timeout: 30_000 });
      await expectAnswered(page, "what is left?");
      // The sheet's own header carries the title and Close; the panel adds no second one.
      await expect(sheetHeader(page, "By the way")).toBeVisible();
      await expect(page.getByTestId("btw-hide")).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("by-the-way-phone-sheet.png") });

      await closeSheet(page, "By the way");
      await expect(page.getByTestId("btw-panel")).toHaveCount(0, { timeout: 10_000 });

      await page.getByTestId("btw-chip").click();
      await expect(page.getByTestId("btw-panel")).toBeVisible({ timeout: 10_000 });
      await expect(
        page.getByTestId("btw-talk").getByText("what is left?", { exact: true }),
      ).toBeVisible();
    });
  });
});
