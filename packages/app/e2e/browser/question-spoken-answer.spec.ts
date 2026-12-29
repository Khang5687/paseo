import { expect, test, type Page } from "../support/fixtures";
import { expectComposerText } from "../support/helpers/composer";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { expectDictationToast, installSyntheticMicrophone } from "../support/helpers/dictation";
import {
  createDictationStreamController,
  type DictationGateBehavior,
} from "../support/helpers/dictation-stream-gate";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { waitForSettledRow } from "../support/helpers/sheet-layout";

// The mic in a question's answer box: the recording stands in the box's place, the words land in
// that question's answer, and he sends them with the others.

test.use({ channel: "chromium", launchOptions: { args: ["--use-fake-device-for-media-stream"] } });

const QUESTIONS_REPLY = [
  "Two things before I build.",
  "",
  "❓ **Q100** - **Strip icons**: round or square?",
  "",
  "➡️ square icons with the project letter",
  "",
  "---",
  "",
  "❓ **Q104** - **Sidebar order**: what do I build first?",
  "",
  "➡️ the project strip first",
].join("\n");

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function openQuestions(page: Page, speech: DictationGateBehavior) {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "spoken-answer-",
    title: "Spoken answer",
    initialPrompt: "Plan the sidebar.",
    featureValues: { mockAssistantResponses: [QUESTIONS_REPLY, "Thanks, building now."] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  await installSyntheticMicrophone(page);
  const dictation = createDictationStreamController(await installDaemonWebSocketGate(page));
  dictation.configure(speech);
  await openAgentRoute(page, workspace);
  const pill = page.getByTestId("open-questions-pill");
  await expect(pill).toContainText("2 open questions", { timeout: 30_000 });
  await pill.click();
  await waitForSettledRow(page.getByTestId("open-questions-send"));
  return workspace;
}

async function startTalking(page: Page) {
  await button(page, "Start dictation: Q104 · Sidebar order").click();
  // Two seconds of sound, so the readout has settled.
  await expect(page.getByTestId("dictation-bar").getByText("00:02")).toBeVisible();
}

for (const { name, width, height, touch } of [
  { name: "phone", width: 360, height: 792, touch: true },
  // What the keyboard leaves of that phone, which a test browser does not have.
  { name: "keyboard", width: 360, height: 460, touch: true },
  { name: "wide", width: 1440, height: 900, touch: false },
]) {
  test.describe(`on a ${name} window`, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch });

    test("spoken words land in the box he spoke to and are sent with the rest", async ({
      page,
    }, info) => {
      const workspace = await openQuestions(page, {
        transcriptText: "round chips first",
        failFinish: (attempt) =>
          attempt === 0 ? { error: "The speech engine is not running", retryable: false } : null,
      });
      try {
        const field = page.getByTestId("open-question-Q104-text");
        const mic = page.getByTestId("open-question-Q104-text-mic");
        const before = await field.boundingBox();
        await page.getByTestId("open-question-Q100-pick").click();
        await startTalking(page);
        await expect(page.getByTestId("dictation-bar")).toBeInViewport({ ratio: 0.99 });
        await expect(field).toHaveCount(0);
        await expect(button(page, "Insert transcription and send")).toHaveCount(0);
        await page.screenshot({ path: info.outputPath("recording.png") });

        await button(page, "Insert transcription").click();
        await expect(button(page, "Retry dictation")).toBeVisible();
        await expect(page.getByTestId("dictation-bar")).toBeInViewport({ ratio: 0.99 });
        await page.screenshot({ path: info.outputPath("failed.png") });

        // Retry stands where the last tap was; a double tap there is not for it (MovedPressGuard).
        await page.waitForTimeout(500);
        await button(page, "Retry dictation").click();
        await expect(field).toHaveValue("round chips first");
        await expect(field).toBeInViewport({ ratio: 0.99 });
        await expect(mic).toBeInViewport({ ratio: 0.99 });
        // The mic makes the box no higher, and by touch the words do not raise the keyboard.
        expect((await field.boundingBox())?.height).toBe(before?.height);
        await (touch ? expect(field).not.toBeFocused() : expect(field).toBeFocused());
        await page.screenshot({ path: info.outputPath("landed.png") });

        await page.getByTestId("open-questions-send").click();
        // Both close, though only one answer is marked as spoken; the chat shows no mark.
        await expect(page.getByTestId("open-questions-pill")).toHaveCount(0);
        const sent = page.getByTestId("user-message").last();
        await expect(sent).toContainText("Q104 (Sidebar order) round chips first");
        await expect(sent).not.toContainText("spoken");
      } finally {
        await workspace.cleanup();
      }
    });
  });
}

test.describe("a question that closes while he speaks", () => {
  test.use({ viewport: { width: 360, height: 792 }, isMobile: true, hasTouch: true });

  test("keeps his recording in the sheet and puts the words in the message box", async ({
    page,
  }, info) => {
    const workspace = await openQuestions(page, { transcriptText: "round chips first" });
    try {
      await startTalking(page);
      await workspace.client.closeAgentQuestions({
        agentId: workspace.agentId,
        labels: ["Q100", "Q104"],
      });
      await expect(page.getByTestId("open-question-Q104-gone")).toBeVisible();
      await expect(page.getByTestId("dictation-bar")).toBeInViewport({ ratio: 0.99 });
      await page.screenshot({ path: info.outputPath("closed-while-speaking.png") });

      await button(page, "Insert transcription").click();
      await expectDictationToast(page, /Your words are in the chat's message box/);
      await expect(page.getByTestId("open-questions-pill")).toHaveCount(0);
      await expectComposerText(page, "Q104 (Sidebar order) round chips first");
      await page.screenshot({ path: info.outputPath("in-the-message-box.png") });
    } finally {
      await workspace.cleanup();
    }
  });
});
