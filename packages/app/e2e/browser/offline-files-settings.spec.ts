import {
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
} from "../../../../scripts/property-tests.mjs";
import { expect, test } from "../support/fixtures";

const LIMITS = ["offlineFilesRetentionDays", "offlineFilesMaxTotalMb", "offlineFilesMaxFileMb"];

// Settings > Files > Saved on this device: each limit box is 96 px wide on a phone and on desktop,
// not as wide as its text.
for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
]) {
  test(`offline file limits keep their box width at ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/settings/files");
    const section = page.getByTestId("offline-files-settings");
    await expect(section).toBeVisible({ timeout: 30_000 });
    for (const limit of LIMITS) {
      const box = await section.getByTestId(`offline-files-${limit}-container`).boundingBox();
      expect(box?.width).toBe(96);
    }
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`offline-limits-${viewport.width}.png`) });
  });
}

test("rule: a limit box keeps its width at any window size, whatever number is in it", async ({
  page,
}) => {
  await page.goto("/settings/files");
  const section = page.getByTestId("offline-files-settings");
  await expect(section).toBeVisible({ timeout: 30_000 });
  await assertProperty(
    asyncProperty(
      constantFrom(...LIMITS),
      integer({ min: 320, max: 1_700 }),
      integer({ min: 0, max: 999_999_999_999 }),
      async (limit, width, number) => {
        await page.setViewportSize({ width, height: 900 });
        await section.getByTestId(`offline-files-${limit}`).fill(String(number));
        const box = await section.getByTestId(`offline-files-${limit}-container`).boundingBox();
        expect(box?.width).toBe(96);
      },
    ),
    { numRuns: 25 },
  );
});
