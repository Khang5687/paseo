/**
 * @vitest-environment jsdom
 */
import React, { act, forwardRef, useCallback, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { describeCallItem } from "@/tool-calls/open-call";
import type { ToolCallItem } from "@/types/stream";
import { ToolCallSheetProvider, useToolCallSheet } from "./tool-call-sheet";

// Gorhom lays a sheet out from native measurements, which jsdom has none of. This draws the
// sheet's content in place.
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  IsolatedBottomSheetModal: forwardRef(function Sheet({ children }: { children?: ReactNode }, _) {
    return <section data-testid="sheet">{children}</section>;
  }),
  useIsolatedBottomSheetVisibility: () => ({
    sheetRef: () => {},
    handleSheetChange: () => {},
    handleSheetDismiss: () => {},
  }),
}));
vi.mock("@gorhom/bottom-sheet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@gorhom/bottom-sheet")>()),
  BottomSheetScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal("React", React);
void i18n;

function command(status: "running" | "failed", output: string): ToolCallItem {
  return {
    kind: "tool_call",
    id: "c1",
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: "c1",
        name: "Bash",
        status,
        error: status === "failed" ? { message: "exit 1" } : null,
        detail: { type: "shell", command: "npm test", output },
      },
    },
  };
}

function Row({ item }: { item: ToolCallItem }) {
  const { openToolCall } = useToolCallSheet();
  const open = useCallback(
    () =>
      openToolCall({
        itemId: item.id,
        cwd: undefined,
        serverId: undefined,
        call: describeCallItem(item),
      }),
    [item, openToolCall],
  );
  return (
    <button type="button" onClick={open}>
      open
    </button>
  );
}

it("shows a command's result in its open sheet, after its row left the chat", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (item: ToolCallItem, showRow: boolean) =>
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ToolCallSheetProvider tail={[item]}>
            {showRow ? <Row item={item} /> : null}
          </ToolCallSheetProvider>
        </QueryClientProvider>,
      ),
    );
  const state = () => container.querySelector('[data-testid="tool-call-sheet-state"]')?.textContent;

  render(command("running", ""), true);
  act(() => container.querySelector("button")!.click());
  expect(state()).toBe("Running");

  render(command("failed", "1 test FAILED"), false);
  expect(state()).toBe("Failed");
  expect(container.textContent).toContain("1 test FAILED");

  act(() => root.unmount());
  container.remove();
});
