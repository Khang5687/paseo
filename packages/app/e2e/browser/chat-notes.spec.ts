import { expect, test, type Page } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const MARK = "paseo-chat-note-open";

/** The words marked as noted, and whether the mark has a color. */
function notedWords(page: Page) {
  return page.evaluate((name) => {
    const range = Array.from(CSS.highlights.get(name) ?? [])[0];
    if (!(range instanceof Range)) return null;
    const element = range.startContainer.parentElement;
    const { backgroundColor } = getComputedStyle(element ?? document.body, `::highlight(${name})`);
    return {
      text: range.toString(),
      colored: !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor),
    };
  }, MARK);
}

test("marks the words of a note in the chat", async ({ page }, testInfo) => {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "chat-notes-",
    title: "Chat notes",
    initialPrompt: "Say something to note",
    featureValues: { mockAssistantResponse: "Remember the watermelon tomorrow." },
  });
  try {
    await openAgentRoute(page, agent);
    const message = page.getByTestId("assistant-message").filter({ visible: true }).last();
    await expect(message).toContainText("watermelon");
    expect(await notedWords(page)).toBeNull();

    await message.getByText("Remember the watermelon tomorrow.").selectText();
    await page.getByTestId("chat-add-note").click();
    await page.getByTestId("note-composer-text").fill("Buy one");
    await page.getByTestId("note-composer-save").click();
    await expect
      .poll(() => notedWords(page))
      .toEqual({ text: "Remember the watermelon tomorrow.", colored: true });
    await page.screenshot({ path: testInfo.outputPath("chat-note-mark.png") });
  } finally {
    await agent.cleanup();
  }
});
