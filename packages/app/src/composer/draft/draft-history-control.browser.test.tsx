import { act, cleanup, render } from "@testing-library/react";
import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import React from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { page } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { DraftHistoryControl } from "./draft-history-control";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));
afterEach(cleanup);

const HISTORY = [{ id: "draft-1", createdAt: 1, preview: "Fix the login", attachmentCount: 0 }];
function ignore() {}

async function pillWidth(screenWidth: number, language: string): Promise<number> {
  await page.viewport(screenWidth, 844);
  await expect.poll(() => window.innerWidth).toBe(screenWidth);
  // The app hears of the new size in the frame that follows.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await act(async () => void (await i18n.changeLanguage(language)));
  const { getByTestId, unmount } = render(
    <I18nextProvider i18n={i18n}>
      <CoreRegistriesProvider>
        <div style={ROW}>
          <DraftHistoryControl history={HISTORY} onRestore={ignore} />
        </div>
      </CoreRegistriesProvider>
    </I18nextProvider>,
  );
  const { width } = getByTestId("draft-history-trigger").getBoundingClientRect();
  unmount();
  return width;
}

const ROW = { display: "flex", flexDirection: "row" } as const;
const languages = constantFrom("en", "vi", "fr", "ru", "ja", "ar");

test("rule: on a phone, the old drafts button leaves the line above the message box to what waits", async () => {
  onTestFinished(async () => void (await i18n.changeLanguage("en")));
  await assertProperty(
    asyncProperty(integer({ min: 320, max: 500 }), languages, async (screenWidth, language) => {
      expect(await pillWidth(screenWidth, language)).toBeLessThan(44);
    }),
    { numRuns: 25 },
  );
});

test("names the button in words on a wide screen", async () => {
  expect(await pillWidth(1280, "en")).toBeGreaterThan(80);
});
