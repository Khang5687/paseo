import { expect, test } from "../support/fixtures";
import { composerLocator, expectComposerText } from "../support/helpers/composer";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

test("words typed with no signal stay in the box when another device wrote in the same chat", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const gate = await installDaemonWebSocketGate(page);
  const session = await seedMockAgentWorkspace({
    repoPrefix: "draft-two-devices-",
    title: "Draft on two devices",
  });
  try {
    await openAgentRoute(page, session);
    const box = composerLocator(page);
    await expect(box).toBeEditable({ timeout: 30_000 });
    await box.fill("start");
    const setDraft = async (text: string, updatedAt: number) => {
      const result = await session.client.setAgentDraft({
        agentId: session.agentId,
        text,
        attachments: [],
        updatedAt,
        baseRevision: null,
      });
      return result.state?.draft?.text;
    };
    // The host turns down an older draft and answers with the one it holds.
    await expect.poll(() => setDraft("", 0)).toBe("start");

    await gate.drop();
    await gate.waitForBlockedConnection();
    await box.fill("a long thought from the train");
    await setDraft("two words", Date.now() + 60_000);
    gate.restore();

    await expectComposerText(box, "a long thought from the train\n\ntwo words", {
      timeout: 30_000,
    });
  } finally {
    await session.cleanup();
  }
});
