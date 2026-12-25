import React, { act, type ReactNode } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  oneof,
  record,
  stringMatching,
} from "fast-check";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { dropSettingsEdit } from ".";
import { SettingsTextSheet } from "./text-sheet";

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};
const EDIT_KEY = "system-prompt::test";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  // The phone sheet is a stub in this suite, so this is the width that opens a dialog.
  await page.viewport(1024, 768);
});
afterEach(() => {
  unmount();
  dropSettingsEdit(EDIT_KEY);
  vi.restoreAllMocks();
});

function unmount(): void {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
}

function ScreenProviders({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <ViewportProvider>
          <ToastProvider>
            <CoreRegistriesProvider>{children}</CoreRegistriesProvider>
          </ToastProvider>
        </ViewportProvider>
      </SafeAreaProvider>
    </I18nextProvider>
  );
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <ScreenProviders>
      <KeyboardRoot>
        <PortalProvider>
          <BottomSheetModalProvider>
            {children}
            <PortalHost name="modal" />
          </BottomSheetModalProvider>
        </PortalProvider>
      </KeyboardRoot>
    </ScreenProviders>
  );
}

async function openSheet({
  savedText,
  onSave = async () => {},
  onClose,
}: {
  savedText: string;
  onSave?: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  unmount();
  container = document.createElement("div");
  container.style.cssText = "width:100vw;height:100vh;display:flex;flex-direction:column;";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <Providers>
        <SettingsTextSheet
          editKey={EDIT_KEY}
          title="System prompt"
          placeholder="Always keep replies concise."
          savedText={savedText}
          onSave={onSave}
          onClose={onClose}
          testID="prompt"
        />
      </Providers>,
    );
  });
  await expect.poll(readBox).not.toBeNull();
}

function box(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>('[data-testid="prompt-input"]');
}

function readBox(): string | null {
  return box()?.value ?? null;
}

async function type(text: string): Promise<void> {
  const input = box();
  if (!input) throw new Error("The text box is not on screen");
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressLabel(label: string): void {
  const button = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!button) throw new Error(`No "${label}" on screen`);
  button.click();
}

const WAYS_OUT = {
  "the X": () => pressLabel(i18n.t("common.actions.close")),
  "a tap beside the sheet": () => pressLabel(i18n.t("common.actions.dismiss")),
  Escape: () => {
    box()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
    );
  },
  Cancel: () => {
    const cancel = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      (button) => button.textContent === i18n.t("common.actions.cancel"),
    );
    if (!cancel) throw new Error("No Cancel on screen");
    cancel.click();
  },
} as const;

type WayOut = keyof typeof WAYS_OUT;

async function leaveBy(way: WayOut): Promise<void> {
  await act(async () => WAYS_OUT[way]());
}

const words = array(
  oneof(
    stringMatching(/^[a-z ]{0,30}$/),
    constantFrom("\n", "\n\n", "Trả lời ngắn gọn, đừng xóa gì cả. ", "👩‍👩‍👧 ", "🙂", '"', "?"),
    constantFrom("Always answer in short words. ".repeat(200)),
  ),
  { maxLength: 8 },
).map((parts) => parts.join(""));

it("rule: words typed in a settings sheet never go away without his yes", async () => {
  const confirm = vi.spyOn(window, "confirm");
  await assertProperty(
    asyncProperty(
      words,
      words,
      array(record({ way: constantFrom(...(Object.keys(WAYS_OUT) as WayOut[])), yes: boolean() }), {
        minLength: 1,
        maxLength: 4,
      }),
      async (savedText, typed, tries) => {
        dropSettingsEdit(EDIT_KEY);
        const onClose = vi.fn();
        await openSheet({ savedText, onClose });
        await type(typed);

        for (const { way, yes } of tries) {
          confirm.mockReset().mockReturnValue(yes);
          await leaveBy(way);
          const unsaved = typed !== savedText;
          expect(confirm).toHaveBeenCalledTimes(unsaved ? 1 : 0);
          expect(onClose).toHaveBeenCalledTimes(unsaved && !yes ? 0 : 1);
          if (onClose.mock.calls.length > 0) return;
          expect(readBox()).toBe(typed);
        }
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

describe("the settings text sheet", () => {
  it("asks once and keeps a long prompt when he says no", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onClose = vi.fn();
    await openSheet({ savedText: "", onClose });
    await type("Always answer in short words, and ask before you delete anything.");

    await leaveBy("a tap beside the sheet");

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toContain("Throw away your changes?");
    expect(onClose).not.toHaveBeenCalled();
    expect(readBox()).toBe("Always answer in short words, and ask before you delete anything.");
  });

  it("brings the words back when the sheet was taken away without asking", async () => {
    await openSheet({ savedText: "", onClose: vi.fn() });
    await type("half a prompt");
    unmount();

    await openSheet({ savedText: "", onClose: vi.fn() });

    expect(readBox()).toBe("half a prompt");
  });

  it("stays open with the words and says why when the host did not store them", async () => {
    const onClose = vi.fn();
    await openSheet({
      savedText: "",
      onClose,
      onSave: async () => {
        throw new Error("Host disconnected");
      },
    });
    await type("a prompt");

    await page.getByTestId("prompt-save").click();

    await expect.element(page.getByTestId("prompt-error")).toHaveTextContent("Host disconnected");
    expect(readBox()).toBe("a prompt");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes without a question once the words are stored", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const onClose = vi.fn();
    const onSave = vi.fn(async () => {});
    await openSheet({ savedText: "", onClose, onSave });
    await type("a prompt");

    await page.getByTestId("prompt-save").click();

    await expect.poll(() => onClose.mock.calls.length).toBe(1);
    expect(onSave).toHaveBeenCalledWith("a prompt");
    expect(confirm).not.toHaveBeenCalled();
  });
});
