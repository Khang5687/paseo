import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { buildSettingsSectionRoute } from "@/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { expectNearBottom, readScrollMetrics } from "../support/helpers/agent-bottom-anchor";
import { submitMessage } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const OUT = path.resolve(process.env.PICTURES_OUT ?? "pictures");

async function pickBrightBackground(page: Page): Promise<void> {
  await page.goto(buildSettingsSectionRoute("appearance"));
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = 1200;
    const context = canvas.getContext("2d")!;
    const colors = context.createLinearGradient(0, 0, 1600, 1200);
    colors.addColorStop(0, "#fff3b0");
    colors.addColorStop(0.5, "#ff8fab");
    colors.addColorStop(1, "#8ecae6");
    context.fillStyle = colors;
    context.fillRect(0, 0, 1600, 1200);
    return canvas.toDataURL("image/png");
  });
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("settings-background-add").click();
  await (await chooser).setFiles({
    name: "bright.png",
    mimeType: "image/png",
    buffer: Buffer.from(dataUrl.split(",")[1], "base64"),
  });
  await page.waitForTimeout(3_000);
}

for (const scene of [
  { name: "phone-text-15", width: 360, height: 792, text: 15, picture: false },
  { name: "phone-text-18", width: 360, height: 792, text: 18, picture: false },
  { name: "phone-text-15-picture", width: 360, height: 792, text: 15, picture: true },
  { name: "mac", width: 1280, height: 800, text: 15, picture: false },
  { name: "mac-picture", width: 1280, height: 800, text: 15, picture: true },
]) {
  test(`a reply is followed, and stays where it was left: ${scene.name}`, async ({ page }) => {
    test.setTimeout(240_000);
    await mkdir(OUT, { recursive: true });
    const shot = (step: string) =>
      page.screenshot({ path: path.join(OUT, `${scene.name}-${step}.png`) });
    const writing = await seedMockAgentWorkspace({
      repoPrefix: "writing-",
      title: "A long reply",
      model: "thirty-minute-stream",
    });
    const other = await seedMockAgentWorkspace({ repoPrefix: "other-", title: "Another chat" });
    try {
      await page.setViewportSize({ width: scene.width, height: scene.height });
      await page.addInitScript((contentFontSize) => {
        localStorage.setItem(
          "@paseo:app-settings",
          JSON.stringify({ chatDisplay: "full", theme: "dark", contentFontSize }),
        );
      }, scene.text);
      if (scene.picture) await pickBrightBackground(page);
      await openAgentRoute(page, writing);
      await submitMessage(page, "Tell me about it");
      await expect(
        page.getByTestId("assistant-message").filter({ visible: true }).first(),
      ).toBeVisible({ timeout: 60_000 });

      // Long enough to run off the screen, and the chat must have followed it.
      await expect
        .poll(
          async () => {
            const { contentHeight, viewportHeight } = await readScrollMetrics(page);
            return contentHeight - viewportHeight;
          },
          { timeout: 120_000 },
        )
        .toBeGreaterThan(400);
      for (let look = 0; look < 5; look += 1) {
        await expectNearBottom(page);
        await page.waitForTimeout(500);
      }
      await shot("following");

      // Away and back: it is at its end again.
      await openAgentRoute(page, other);
      await page.waitForTimeout(1_500);
      await page.goBack();
      await expect(
        page.getByTestId("assistant-message").filter({ visible: true }).first(),
      ).toBeVisible({ timeout: 30_000 });
      await expectNearBottom(page);

      // A reader who scrolled up is left alone while the reply grows.
      await page.mouse.move(scene.width / 2, scene.height / 2);
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(500);
      const { offsetY } = await readScrollMetrics(page);
      await page.waitForTimeout(4_000);
      expect(Math.abs((await readScrollMetrics(page)).offsetY - offsetY)).toBeLessThanOrEqual(2);
      await shot("scrolled-up");
    } finally {
      await writing.cleanup();
      await other.cleanup();
    }
  });
}
