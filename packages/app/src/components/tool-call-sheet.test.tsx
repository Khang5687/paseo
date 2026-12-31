/**
 * @vitest-environment jsdom
 */
import React, { act, forwardRef, useCallback, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { CommandEnd } from "@getpaseo/protocol/run-tells/schemas";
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

function commandEnded(commandEnd: CommandEnd): ToolCallItem {
  const text = "These are not the owner's words.\n\n```bash\nnpm test\n```";
  return {
    kind: "tool_call",
    id: "c1",
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: "c1",
        name: "command_ended",
        status: "completed",
        error: null,
        detail: { type: "plain_text", label: "C6 ended", text, commandEnd },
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

function openSheet(first: ToolCallItem) {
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
  render(first, true);
  act(() => container.querySelector("button")!.click());
  return {
    render,
    text: () => container.textContent,
    state: () => container.querySelector('[data-testid="tool-call-sheet-state"]')?.textContent,
    close() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

it("shows a command's result in its open sheet, after its row left the chat", () => {
  const sheet = openSheet(command("running", ""));
  expect(sheet.state()).toBe("Running");

  sheet.render(command("failed", "1 test FAILED"), false);
  expect(sheet.state()).toBe("Failed");
  expect(sheet.text()).toContain("1 test FAILED");
  sheet.close();
});

it.each<[string, Omit<CommandEnd, "summary">]>([
  ["Ended, 41m 03s", { outcome: "ended", exitCode: 0, durationSeconds: 2463 }],
  ["Failed, exit 3, 6s", { outcome: "failed", exitCode: 3, durationSeconds: 6 }],
  ["Stopped by hand", { outcome: "stopped", exitCode: 0, durationSeconds: 6 }],
  ["Result unknown", { outcome: "lost" }],
  ["Never started", { outcome: "unstarted" }],
])("the notice of a command says %s, not that the notice is done", (state, end) => {
  const sheet = openSheet(
    commandEnded({ ...end, summary: "C6 is over.", command: "npm test", output: "a\nb" }),
  );
  expect(sheet.state()).toBe(state);
  expect(sheet.text()).toContain("C6 is over.npm testLast 2 linesa\nb");
  expect(sheet.text()).not.toContain("```");
  expect(sheet.text()).not.toContain("owner");
  sheet.close();
});
