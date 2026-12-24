import React, { act, type ReactNode } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Dimensions } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { ReviewCommentSheet } from "./comment-sheet";
import type { InlineReviewActions, InlineReviewEditorState } from "./geometry";

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};
const NOOP = () => {};
const FILL = { flex: 1 } as const;
const TEST_EDITOR: InlineReviewEditorState = {
  target: {
    key: "src/example.ts:new:12",
    filePath: "src/example.ts",
    hunkHeader: "@@ -10,3 +10,3 @@",
    hunkIndex: 0,
    lineIndex: 2,
    oldLineNumber: null,
    newLineNumber: 12,
    side: "new",
    lineNumber: 12,
    lineType: "add",
    content: "const next = value;",
  },
  commentId: null,
  body: "Check edge case",
};
const TEST_ACTIONS: InlineReviewActions = {
  commentsByTarget: new Map(),
  editor: TEST_EDITOR,
  onStartComment: NOOP,
  onEditComment: NOOP,
  onCancelEditor: () => {
    throw new Error("Only the Cancel button drops his words");
  },
  onChangeEditorBody: NOOP,
  onSaveEditor: NOOP,
  onDeleteComment: NOOP,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => vi.stubGlobal("React", React));
afterEach(unmount);

function unmount(): void {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
}

function nextPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function SheetProviders({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <ViewportProvider>
          <CoreRegistriesProvider>{children}</CoreRegistriesProvider>
        </ViewportProvider>
      </SafeAreaProvider>
    </I18nextProvider>
  );
}

function mount(node: ReactNode) {
  container = document.createElement("div");
  container.style.cssText = "width:100vw;height:100vh;display:flex;flex-direction:column;";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <GestureHandlerRootView style={FILL}>
        <SheetProviders>
          <KeyboardRoot>
            <PortalProvider>
              <BottomSheetModalProvider>
                {node}
                <PortalHost name="modal" />
              </BottomSheetModalProvider>
            </PortalProvider>
          </KeyboardRoot>
        </SheetProviders>
      </GestureHandlerRootView>,
    );
  });
}

/** The part of the comment box he can see: on screen, and not under the buttons. */
function visibleInputHeight(): number {
  const input = document.querySelector('[data-testid="review-comment-input"]');
  const save = document.querySelector(
    `[aria-label="${i18n.t("review.comment.saveAccessibility")}"]`,
  );
  if (!input || !save) return 0;
  const box = input.getBoundingClientRect();
  return Math.min(box.bottom, save.getBoundingClientRect().top, window.innerHeight) - box.top;
}

// The phone sheet is a stub in this suite, so these are the widths that open a dialog.
it("rule: the comment box shows at least three lines, however short the window is", async () => {
  const threeLines = 60;
  await assertProperty(
    asyncProperty(
      constantFrom(820, 1024, 1440),
      integer({ min: 400, max: 900 }),
      async (width, height) => {
        unmount();
        await page.viewport(width, height);
        await expect.poll(() => Dimensions.get("window").height).toBe(height);
        mount(
          <ReviewCommentSheet
            enabled
            editor={TEST_EDITOR}
            reviewActions={TEST_ACTIONS}
            onChangeBody={NOOP}
            onDismiss={NOOP}
          />,
        );
        await expect.poll(visibleInputHeight).toBeGreaterThanOrEqual(threeLines);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("asks to be closed, and does not cancel, when he taps beside the sheet", async () => {
  await page.viewport(1024, 768);
  const onDismiss = vi.fn();
  mount(
    <ReviewCommentSheet
      enabled
      editor={TEST_EDITOR}
      reviewActions={TEST_ACTIONS}
      onChangeBody={NOOP}
      onDismiss={onDismiss}
    />,
  );
  await nextPaint();
  await page.getByLabelText(i18n.t("common.actions.dismiss")).click({ position: { x: 5, y: 5 } });
  expect(onDismiss).toHaveBeenCalledOnce();
});

describe("ReviewCommentSheet on wide viewports", () => {
  it("sets an explicit desktopHeight so native Yoga cannot collapse the multiline comment input", async () => {
    await page.viewport(1024, 768);
    mount(
      <ReviewCommentSheet
        enabled
        editor={TEST_EDITOR}
        reviewActions={TEST_ACTIONS}
        onChangeBody={NOOP}
        onDismiss={NOOP}
      />,
    );
    await nextPaint();

    const sheet = document.querySelector('[data-testid="review-comment-sheet"]');
    expect(sheet).toBeInstanceOf(HTMLElement);
    const dialog = (sheet as HTMLElement).querySelector('[role="dialog"]');
    expect(dialog).toBeInstanceOf(HTMLElement);

    // Explicit desktopHeight bounds the wide card so flex: 1 FormTextInput cannot collapse in Yoga.
    expect((dialog as HTMLElement).style.height).toBe("50%");
    const textarea = (dialog as HTMLElement).querySelector("textarea");
    expect(textarea).toBeInstanceOf(HTMLTextAreaElement);
    expect((textarea as HTMLTextAreaElement).getBoundingClientRect().height).toBeGreaterThan(80);
  });
});
