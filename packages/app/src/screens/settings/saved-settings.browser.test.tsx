import { act, type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient } from "@tanstack/react-query";
import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  option,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { NotificationsSection } from "@/components/settings/notifications-section";
import { loadAppSettingsFromStorage, saveAppSettings } from "@/hooks/use-settings";
import { AppearanceSection } from "@/screens/settings/appearance/appearance-section";
import { TerminalSection } from "@/screens/settings/terminal/terminal-section";
import { find, mountInApp, typeInto, unmountFromApp } from "@/test/mount-in-app";

beforeEach(async () => {
  await page.viewport(390, 844);
  await AsyncStorage.clear();
});
afterEach(() => {
  unmountFromApp();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function boxOf(label: string): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
}

/** Opens a settings page and waits until it shows what is saved on this device. */
async function open(settingsPage: ReactNode, label: string): Promise<HTMLInputElement> {
  const queryClient = await mountInApp(settingsPage);
  await expect.poll(() => queryClient.isFetching()).toBe(0);
  await expect.poll(() => boxOf(label)).not.toBeNull();
  const box = boxOf(label);
  if (!box) throw new Error(`${label} is not on screen`);
  return box;
}

const FINISH = {
  "leaves the box": async (box: HTMLInputElement) => {
    await act(async () => {
      box.focus();
      box.blur();
    });
  },
  "presses Enter": async (box: HTMLInputElement) => {
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  },
  "closes the page": async () => unmountFromApp(),
} as const;
type Finish = keyof typeof FINISH;

const SCROLLBACK = "Terminal scrollback lines";

it("rule: the terminal scrollback box shows the number of lines that is saved", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 0, max: 2_000_000_000 }),
      constantFrom<Finish>("leaves the box", "presses Enter"),
      async (lines, finish) => {
        const box = await open(<TerminalSection />, SCROLLBACK);
        await typeInto(box, String(lines));
        await FINISH[finish](box);
        await expect
          .poll(async () => (await loadAppSettingsFromStorage()).terminalScrollbackLines)
          .toBe(Math.min(lines, 1_000_000));
        expect(box.value).toBe(String(Math.min(lines, 1_000_000)));
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("cuts 999999999 lines of scrollback to a million and names the range", async () => {
  const box = await open(<TerminalSection />, SCROLLBACK);
  await typeInto(box, "999999999");
  await FINISH["presses Enter"](box);
  expect(box.value).toBe("1000000");
  expect(document.body.textContent).toContain("from 0 to 1,000,000");
});

const SIZE_BOXES = {
  "Interface font size": { setting: "uiBaseFontSize", min: 10, max: 21 },
  "Content font size": { setting: "contentFontSize", min: 10, max: 21 },
  "Code font size": { setting: "codeFontSize", min: 9, max: 22 },
} as const;

it("rule: a text size he typed is there when he opens the page again, however he left it", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...(Object.keys(SIZE_BOXES) as (keyof typeof SIZE_BOXES)[])),
      integer({ min: 1, max: 40 }),
      constantFrom(...(Object.keys(FINISH) as Finish[])),
      async (label, size, finish) => {
        const { setting, min, max } = SIZE_BOXES[label];
        const expected = Math.min(max, Math.max(min, size));
        const box = await open(<AppearanceSection />, label);
        await typeInto(box, String(size));
        await FINISH[finish](box);
        await expect.poll(async () => (await loadAppSettingsFromStorage())[setting]).toBe(expected);
        expect((await open(<AppearanceSection />, label)).value).toBe(String(expected));
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("keeps interface size 17 when the page closes with the box still open", async () => {
  const box = await open(<AppearanceSection />, "Interface font size");
  await typeInto(box, "17");
  unmountFromApp();
  await expect.poll(async () => (await loadAppSettingsFromStorage()).uiBaseFontSize).toBe(17);
  expect((await open(<AppearanceSection />, "Interface font size")).value).toBe("17");
});

type BrowserPermission = "granted" | "denied" | "default";

function stubPermission(permission: BrowserPermission | null): void {
  vi.stubGlobal("Notification", permission ? { permission } : undefined);
}

function readAlertNotice(): string {
  return (
    (find("notifications-blocked-alert") ?? find("notifications-unsupported-alert"))?.textContent ??
    ""
  );
}

it("rule: Notifications says so when alerts are on in Paseo but this device shows none", async () => {
  const focused = vi.spyOn(document, "hasFocus");
  const saved = await loadAppSettingsFromStorage();
  await assertProperty(
    asyncProperty(
      boolean(),
      option(constantFrom<BrowserPermission>("granted", "denied", "default")),
      option(constantFrom<BrowserPermission>("granted", "denied", "default")),
      async (enabled, whenOpened, whenBack) => {
        await saveAppSettings({
          queryClient: new QueryClient(),
          updates: { notifications: { ...saved.notifications, enabled } },
        });
        focused.mockReturnValue(true);
        stubPermission(whenOpened);
        const queryClient = await mountInApp(<NotificationsSection />);
        await expect.poll(() => queryClient.isFetching()).toBe(0);
        await expect.poll(() => find("notifications-master-switch")).not.toBeNull();
        const saysSo = (permission: BrowserPermission | null) =>
          enabled && (permission === "denied" || permission === null);
        await expect.poll(() => readAlertNotice() !== "").toBe(saysSo(whenOpened));

        // He changes it in the browser's settings and comes back to Paseo.
        stubPermission(whenBack);
        for (const inFront of [false, true]) {
          focused.mockReturnValue(inFront);
          await act(async () => {
            window.dispatchEvent(new Event(inFront ? "focus" : "blur"));
          });
        }
        await expect.poll(() => readAlertNotice() !== "").toBe(saysSo(whenBack));
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("says the browser blocks alerts, and where to allow them", async () => {
  stubPermission("denied");
  await mountInApp(<NotificationsSection />);
  await expect
    .poll(readAlertNotice)
    .toBe(
      "Blocked by this deviceYour browser blocks alerts from Paseo, so none will come. Allow them in the browser's settings for this site.",
    );
});
