import { test, expect } from "../support/fixtures";
import { seedAsking, seedFinished } from "../support/helpers/control-board-chats";
import { openAgentRoute } from "../support/helpers/mock-agent";

for (const [size, viewport] of [["phone",{width:390,height:844}],["ipad",{width:1180,height:820}]] as const) {
  test.describe(size, () => {
    test.use({ viewport });
    test(`archived agent ${size}`, async ({ page }) => {
      test.setTimeout(150_000);
      const ask = await seedAsking("gone-ask-", "Asking", [{ label: "Q1", title: "Width", pick: "full" }]);
      const done = await seedFinished("gone-done-", "Done chat", "All set.");
      const log = async (step: string) => {
        const { entries } = await done.client.fetchAgents({ filter: { includeArchived: true } } as never) as any;
        const mine = entries.map((e: any) => e.agent).filter((a: any) => a.workspaceId === done.workspaceId);
        console.log("SCAN", size, step, JSON.stringify(mine.map((a: any) => [a.id === done.agentId ? "old" : "new", a.archivedAt ? "archived" : "live", a.status])),
          "send:", await page.getByTestId("board-send-review").textContent({ timeout: 1000 }).catch(() => null),
          "card:", await page.getByTestId(`board-left-reply-${done.workspaceId}`).count());
      };
      try {
        await openAgentRoute(page, ask);
        await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
        await page.goto("/board");
        await page.evaluate(([serverId, workspaceId, agentId]) => {
          localStorage.setItem("control-board-replies", JSON.stringify({ state: { replies: { [`${serverId}:${workspaceId}`]: {
            key: `${serverId}:${workspaceId}`, serverId, workspaceId, agentId, projectName: null, title: "Done chat", text: "old words" } } }, version: 1 }));
        }, [process.env.E2E_SERVER_ID ?? "", done.workspaceId, done.agentId]);
        await page.reload();
        await expect(page.getByTestId("board-send-review")).toContainText("1 answer", { timeout: 30_000 });
        await log("typed");
        await done.client.archiveAgent(done.agentId);
        await page.waitForTimeout(4000);
        await log("after exit");
        await page.screenshot({ path: test.info().outputPath(`${size}-exit.png`) });
        const fresh = await done.client.createAgent({ provider: "mock", cwd: done.cwd, workspaceId: done.workspaceId, title: "Fresh", modeId: "load-test", model: "e2e-fast-stream", initialPrompt: "Finish.", featureValues: { mockAssistantResponses: ["Fresh done.", "Noted."] } } as never);
        await done.client.waitForFinish(fresh.id, 30_000);
        await page.waitForTimeout(2000);
        if (size === "phone") {
          await page.getByTestId("board-catch-up-finished").first().click();
          const box = page.getByTestId(`board-ready-reply-text-${done.workspaceId}`);
          if ((await box.count()) === 0) await page.getByTestId(`board-ready-reply-key-${done.workspaceId}`).click();
          console.log("SCAN new box:", JSON.stringify(await box.inputValue()));
          await box.fill("new words");
        }
        await log("new agent");
        await page.screenshot({ path: test.info().outputPath(`${size}-new.png`) });
        const send = page.getByTestId("board-send");
        if ((await send.getAttribute("aria-disabled")) !== "true") await send.click();
        await page.waitForTimeout(4000);
        await log("after SEND");
        await page.screenshot({ path: test.info().outputPath(`${size}-sent.png`) });
      } finally { await ask.cleanup(); await done.cleanup(); }
    });
  });
}
