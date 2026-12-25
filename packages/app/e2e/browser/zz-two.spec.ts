import { test, expect } from "../support/fixtures";
import { seedAsking, seedFinished } from "../support/helpers/control-board-chats";
import { openAgentRoute } from "../support/helpers/mock-agent";

for (const [size, viewport] of [["phone",{width:390,height:844}],["ipad",{width:1180,height:820}]] as const) {
  test.describe(size, () => {
    test.use({ viewport });
    test(`two agents ${size}`, async ({ page }) => {
      test.setTimeout(170_000);
      const ask = await seedAsking("gone-ask-", "Asking", [{ label: "Q1", title: "Width", pick: "full" }]);
      const done = await seedFinished("gone-done-", "Done chat", "All set.");
      const ws = done.workspaceId;
      const shot = (n: string) => page.screenshot({ path: test.info().outputPath(`${size}-${n}.png`) });
      try {
        await openAgentRoute(page, ask);
        await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
        await done.client.archiveAgent(done.agentId);
        const fresh = await done.client.createAgent({ provider: "mock", cwd: done.cwd, workspaceId: ws, title: "Fresh", modeId: "load-test", model: "e2e-fast-stream", initialPrompt: "Finish.", featureValues: { mockAssistantResponses: ["Fresh done.", "Noted."] } } as never);
        await done.client.waitForFinish(fresh.id, 30_000);
        await page.goto("/board");
        await page.evaluate(([serverId, workspaceId, agentId, freshId, name]) => {
          const one = (key: string, agent: string, text: string) => ({ [key]: { key, serverId, workspaceId, agentId: agent, title: "main", projectName: name, text } });
          const chat = `${serverId}:${workspaceId}`;
          localStorage.setItem("control-board-replies", JSON.stringify({ state: { replies: { ...one(`${chat}:${agentId}`, agentId!, "old words"), ...one(false ? chat : `${chat}:${freshId}`, freshId!, "new words") } }, version: 1 }));
        }, [process.env.E2E_SERVER_ID ?? "", ws, done.agentId, fresh.id, done.cwd.split('/').pop()]);
        await page.reload();
        await expect(page.getByTestId("board-send-review")).toContainText("1 answer", { timeout: 30_000 });
        await done.client.unarchiveAgent(done.agentId);
        await expect(page.getByTestId("board-send-review")).toContainText("2 answers", { timeout: 30_000 });
        for (const words of ["old words", "new words"]) {
          await page.getByTestId("board-send-review").click();
          const line = page.getByTestId(`board-review-reply-${ws}`).filter({ hasText: words });
          await expect(line).toBeVisible();
          await shot(`review-${words.slice(0, 3)}`);
          await line.getByTestId(`board-review-reply-${ws}-change`).click();
          await page.waitForTimeout(2500);
          const boxes = await page.getByTestId(`board-ready-reply-text-${ws}`).evaluateAll((all) => all.map((b) => (b as HTMLTextAreaElement).value));
          console.log("SCAN", size, "Change on", words, "boxes:", JSON.stringify(boxes), "own row:", await page.getByTestId(`board-changed-reply-${ws}`).count());
          await shot(`change-${words.slice(0, 3)}`);
        }
        const own = page.getByTestId(`board-changed-reply-open-${ws}`);
        await page.getByTestId("board-send-review").click();
        await page.getByTestId(`board-review-reply-${ws}`).filter({ hasText: "old words" }).getByTestId(`board-review-reply-${ws}-change`).click();
        await page.waitForTimeout(1000);
        if (await own.count()) { await own.click(); await page.waitForTimeout(4000); await shot("open");
          console.log("SCAN", size, "Open shows:", JSON.stringify((await page.getByTestId("assistant-message").allTextContents()).map((s) => s.slice(0, 60)))); }
        await page.getByTestId("board-send").first().click();
        await page.waitForTimeout(4000);
        for (const [name, id] of [["old", done.agentId], ["new", fresh.id]] as const) {
          const page_ = await done.client.fetchAgentTimeline(id, { direction: "tail", limit: 20, projection: "projected" }) as any;
          console.log("SCAN", size, name, "agent got:", JSON.stringify(page_.entries.map((e: any) => e.item).filter((i: any) => i.type === "user_message").map((i: any) => i.text)));
        }
        await shot("sent");
      } finally { await ask.cleanup(); await done.cleanup(); }
    });
  });
}
