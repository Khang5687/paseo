import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type * as LayoutModule from "@/constants/layout";
import { reportNativeUserActivity } from "@/hooks/native-user-activity";
import { SettledPanelContext, createSettledPanelStore } from "@/mobile-panels/settled-panel";
// @ts-expect-error -- the extension picks the phone's file; without it the browser gets the web one
import { NearRowsArea } from "./near-rows-area.tsx";
import { useIsNearRow } from "./near-rows-context";
import type { SidebarRowPlacement, SidebarSection } from "./types";

const openChatListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  registerBeforeNavigateToWorkspaceListener: (listener: () => void) => {
    openChatListeners.add(listener);
    return () => openChatListeners.delete(listener);
  },
}));

vi.mock("./model-provider", () => ({
  useSidebarModelStores: () => ({
    selectionStore: { subscribeKey: () => () => {}, isKeySelected: (key: string) => key === "150" },
  }),
}));

const layout = vi.hoisted(() => ({ isCompact: true }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof LayoutModule>()),
  useIsCompactFormFactor: () => layout.isCompact,
}));

const COUNT = 200;
const keys = Array.from({ length: COUNT }, (_, index) => String(index));

const SECTIONS: SidebarSection[] = [
  {
    key: "all",
    orderKey: null,
    layout: "group",
    header: null,
    expandKey: null,
    rows: {
      kind: "all",
      items: keys.map((key) => ({ key }) as SidebarRowPlacement),
      order: null,
      listTestID: "rows",
    },
    body: [],
  },
];

function Row({ rowKey }: { rowKey: string }) {
  return useIsNearRow(rowKey) ? <i data-key={rowKey} /> : null;
}

function mountList() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const idleSteps: (() => void)[] = [];
  vi.stubGlobal("requestIdleCallback", (step: () => void) => idleSteps.push(step));
  vi.stubGlobal("cancelIdleCallback", () => idleSteps.pop());
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const settledPanel = createSettledPanelStore({ target: "agent", revision: 0 });
  act(() =>
    root.render(
      <SettledPanelContext value={settledPanel}>
        <NearRowsArea sections={SECTIONS} style={null}>
          {keys.map((key) => (
            <Row key={key} rowKey={key} />
          ))}
        </NearRowsArea>
      </SettledPanelContext>,
    ),
  );
  return {
    container,
    settledPanel,
    idleSteps,
    built: () => [...container.querySelectorAll("i")].map((row) => row.dataset.key),
    unmount() {
      act(() => root.unmount());
      container.remove();
      vi.useRealTimers();
    },
  };
}

it("builds one screen and the open chat's row at once, and the rest once the drawer is open", () => {
  const { container, settledPanel, idleSteps, built, unmount } = mountList();
  const screen = Math.ceil(window.innerHeight / 44);
  expect(built()).toEqual([...keys.slice(0, screen), "150"]);
  // Nothing is built in between while the open chat still loads.
  expect(idleSteps).toEqual([]);

  const finger = (type: "touchstart" | "touchmove" | "touchend", clientY: number) =>
    act(() => {
      const target = container.querySelector("i")!;
      const touches = [new Touch({ identifier: 1, target, clientY, pageY: clientY })];
      target.dispatchEvent(
        new TouchEvent(type, { bubbles: true, touches, changedTouches: touches }),
      );
    });
  const step = () => act(() => idleSteps.shift()!());
  settledPanel.setState({ target: "agent-list", revision: 1 });
  vi.advanceTimersByTime(0);
  step();
  const first = built();
  expect(first.length).toBeGreaterThan(screen + 1);
  expect(idleSteps).toHaveLength(1);

  // A tap opens a chat, and the rows must not take that chat's time.
  finger("touchstart", 200);
  finger("touchmove", 202);
  finger("touchend", 202);
  expect(built()).toEqual(first);
  expect(idleSteps).toEqual([]);
  // It opened no chat, so the rest goes on.
  vi.advanceTimersByTime(1000);
  expect(idleSteps).toHaveLength(1);

  finger("touchstart", 200);
  finger("touchmove", 180);
  expect(built().length).toBeGreaterThanOrEqual(screen * 3 - 3);
  expect(built().length).toBeLessThan(COUNT);

  // A chat that opens while the rest is being built comes first.
  expect(idleSteps).toHaveLength(1);
  for (const openChat of openChatListeners) openChat();
  vi.advanceTimersByTime(9000);
  expect(idleSteps).toEqual([]);

  finger("touchmove", 160);
  while (idleSteps.length > 0) step();
  expect(built()).toEqual(keys);
  unmount();
});

it("builds nothing behind a closed drawer while he types or touches the chat", () => {
  const { settledPanel, idleSteps, unmount } = mountList();
  for (let second = 0; second < 30; second += 1) {
    vi.advanceTimersByTime(1000);
    reportNativeUserActivity();
  }
  expect(idleSteps).toEqual([]);

  vi.advanceTimersByTime(10_000);
  expect(idleSteps).toHaveLength(1);
  reportNativeUserActivity();
  expect(idleSteps).toEqual([]);

  // The open drawer shows the rows, so touching it does not stop them.
  settledPanel.setState({ target: "agent-list", revision: 1 });
  vi.advanceTimersByTime(0);
  reportNativeUserActivity();
  expect(idleSteps).toHaveLength(1);
  unmount();
});

it("keeps building the rows of a list beside the chat while he types", () => {
  layout.isCompact = false;
  const { idleSteps, unmount } = mountList();
  vi.advanceTimersByTime(9000);
  reportNativeUserActivity();
  vi.advanceTimersByTime(1000);
  expect(idleSteps).toHaveLength(1);
  unmount();
  layout.isCompact = true;
});
