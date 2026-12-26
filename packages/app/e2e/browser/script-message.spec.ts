import { expect, test } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// A script's message carries a tag that says who sent it. The chat shows the words alone.

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("shows a script's message without its tag", async ({ page }) => {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: "script-message-",
    title: "Manager",
    initialPrompt: "Watch the builds.",
    featureValues: { mockAssistantResponses: ["Watching.", "Noted."] },
  });
  try {
    await workspace.client.waitForFinish(workspace.agentId, 30_000);
    await workspace.client.sendAgentMessage(
      workspace.agentId,
      '<system-agent-home kind="script">\n#1 is READY.\n</system-agent-home>',
    );
    await openAgentRoute(page, {
      workspaceId: workspace.workspaceId,
      agentId: workspace.agentId,
    });
    await expect(page.getByText("#1 is READY.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("system-agent-home")).toHaveCount(0);
  } finally {
    await workspace.cleanup();
  }
});
