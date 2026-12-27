import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { readScrollMetrics } from "../support/helpers/agent-bottom-anchor";
import { submitMessage } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const OUT = path.resolve(process.env.PICTURES_OUT ?? "pictures");

for (const reload of [true, false]) {
  for (const wait of [0, 6_000]) {
    for (const round of [1, 2, 3]) {
      test(`reader ${reload ? "after a reload" : "straight on"}, ${wait} ms later, ${round}`, async ({
        page,
      }) => {
        test.setTimeout(240_000);
        await mkdir(OUT, { recursive: true });
        const writing = await seedMockAgentWorkspace({
          repoPrefix: "writing-",
          title: "A long reply",
          model: "thirty-minute-stream",
        });
        try {
          await page.setViewportSize({ width: 360, height: 792 });
          await openAgentRoute(page, writing);
          await submitMessage(page, "Tell me about it");
          await expect
            .poll(
              async () => {
                const { contentHeight, viewportHeight } = await readScrollMetrics(page);
                return contentHeight - viewportHeight;
              },
              { timeout: 120_000 },
            )
            .toBeGreaterThan(400);
          if (reload) {
            await page.reload();
            await expect(
              page.getByTestId("assistant-message").filter({ visible: true }).first(),
            ).toBeVisible({ timeout: 30_000 });
          }
          await page.waitForTimeout(wait);
          await page.mouse.move(180, 396);
          await page.mouse.wheel(0, -300);
          const track: string[] = [];
          const startedAt = Date.now();
          while (Date.now() - startedAt < 5_000) {
            const metrics = await readScrollMetrics(page);
            track.push(
              `${Date.now() - startedAt}:${Math.round(metrics.offsetY)}/${Math.round(metrics.distanceFromBottom)}`,
            );
            await page.waitForTimeout(150);
          }
          await appendFile(
            path.join(OUT, "tracks.txt"),
            `reload=${reload} wait=${wait} round=${round} ${track.join(" ")}\n`,
          );
        } finally {
          await writing.cleanup();
        }
      });
    }
  }
}
