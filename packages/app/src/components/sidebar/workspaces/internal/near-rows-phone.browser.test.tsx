import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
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

it("builds one screen and the open chat's row at once, and the rest once the list is scrolled", () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const idleSteps: (() => void)[] = [];
  vi.stubGlobal("requestIdleCallback", (step: () => void) => idleSteps.push(step));
  vi.stubGlobal("cancelIdleCallback", () => idleSteps.pop());
  const screen = Math.ceil(window.innerHeight / 44);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <NearRowsArea sections={SECTIONS} style={null}>
        {keys.map((key) => (
          <Row key={key} rowKey={key} />
        ))}
      </NearRowsArea>,
    ),
  );
  const built = () => [...container.querySelectorAll("i")].map((row) => row.dataset.key);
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
  // A tap opens a chat, and the rows must not take that chat's time.
  finger("touchstart", 200);
  finger("touchmove", 202);
  finger("touchend", 202);
  expect(built()).toEqual([...keys.slice(0, screen), "150"]);
  expect(idleSteps).toEqual([]);

  finger("touchstart", 200);
  finger("touchmove", 180);
  expect(built().length).toBeGreaterThanOrEqual(screen * 3 - 3);
  expect(built().length).toBeLessThan(COUNT);

  // A chat that opens while the rest is being built comes first.
  expect(idleSteps).toHaveLength(1);
  for (const openChat of openChatListeners) openChat();
  expect(idleSteps).toEqual([]);

  finger("touchmove", 160);
  while (idleSteps.length > 0) act(() => idleSteps.shift()!());
  expect(built()).toEqual(keys);

  act(() => root.unmount());
  container.remove();
});
