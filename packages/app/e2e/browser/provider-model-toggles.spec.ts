import { expect, test } from "../support/fixtures";
import { expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// Fork #37: in the provider sheet a long model label and id must truncate, never push the
// model checkbox out of its row or off the shared leading rail.
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("every model switch on a phone sits fully on screen on one trailing rail", async ({
  page,
}) => {
  const session = await seedMockAgentWorkspace({
    repoPrefix: "provider-model-toggles-",
    title: "Provider model toggles",
  });
  try {
    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    const selectModel = page.getByRole("button", { name: /Select model/ });
    await expect(selectModel).toBeVisible({ timeout: 30_000 });
    await selectModel.tap();
    await expect(page.getByTestId("agent-controls-model-sheet")).toBeVisible({ timeout: 10_000 });
    await page.getByTestId("agent-controls-model").tap();
    await expect(page.getByTestId("mobile-model-page")).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: /Open .* settings/ }).tap();
    await expect(page.getByTestId("provider-settings-sheet")).toBeVisible({ timeout: 10_000 });

    // The mock provider lists "Max-only thinking stream" / max-only-thinking-stream, whose label
    // plus id is wider than a phone row. The sheet renders every row, so off-screen rows measure.
    // Models are curated with a checkbox on the leading edge of each row (upstream's shown-models
    // list replaced the trailing enable switch); the row text must truncate instead of widening it.
    const rows = page.locator('[data-testid^="provider-shown-model-"]');
    await expect(page.getByTestId("provider-shown-model-max-only-thinking-stream")).toBeAttached({
      timeout: 10_000,
    });
    const rails = await rows.evaluateAll((elements) =>
      elements.map((element) => {
        const rowRect = element.getBoundingClientRect();
        const box = (element.firstElementChild ?? element).getBoundingClientRect();
        return {
          testId: element.getAttribute("data-testid"),
          rowRight: Math.round(rowRect.right),
          scrollOverflow: element.scrollWidth > element.clientWidth,
          left: Math.round(box.left),
          width: Math.round(box.width),
        };
      }),
    );
    expect(rails.length).toBe(6);
    const [first] = rails;
    const viewportWidth = page.viewportSize()?.width ?? 0;
    for (const rail of rails) {
      expect(rail.rowRight).toBeLessThanOrEqual(viewportWidth);
      expect(rail.scrollOverflow).toBe(false);
      expect(rail.left).toBe(first.left);
      expect(rail.width).toBe(first.width);
    }
    expect(first.left).toBeGreaterThanOrEqual(0);
  } finally {
    await session.cleanup();
  }
});
