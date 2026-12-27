import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  nat,
} from "fast-check";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { WorkspaceTabDragScope } from "@/components/workspace-tab-drag-scope";
import { CoreActionsProvider } from "@/core-actions";
import { DragProvider } from "@/dnd";
import {
  PointerCapabilitiesProvider,
  type PointerCapabilitiesSource,
} from "@/hooks/pointer-capabilities";
import { i18n } from "@/i18n/i18next";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import { TabStrip, type TabStripProps } from "@/screens/workspace/tabs/tab-strip";
import {
  createTestTabPresentationResolver,
  createTestTabStripItem,
  DEFAULT_TEST_TAB_STRIP_PROPS,
} from "@/screens/workspace/tabs/tab-strip-test-fixture";
import { FINE_POINTER_SOURCE, TOUCH_POINTER_SOURCE } from "@/test/toolbar-chrome";
import type { WorkspaceLayout } from "@/stores/workspace-layout-store";
import { workspaceRef } from "@/workspace/ref";
import type { WorkspaceTab } from "@/workspace-tabs/model";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
ensurePanelsRegistered();

const screenKind = vi.hoisted(() => ({ isTouch: false }));
vi.mock("@/hooks/hover-reveal", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/hover-reveal")>();
  return {
    ...actual,
    useRevealsWithoutHover: () => actual.useRevealsWithoutHover() || screenKind.isTouch,
  };
});

// The strip reads no data; the shortcut hints on its buttons need the app keybindings.
const queryClient = new QueryClient();

const resolveTestPresentation = createTestTabPresentationResolver();

const container = document.createElement("div");
container.style.width = "600px";
document.body.appendChild(container);
const root = createRoot(container);
afterEach(async () => {
  screenKind.isTouch = false;
  container.style.width = "600px";
  await act(async () => root.render(null));
});

const NOOP = () => {};

interface DragCallbacks {
  onReorderTabsInPane?: (paneId: string, tabIds: string[]) => void;
  onMoveTabToPane?: (tabId: string, paneId: string) => void;
  onSplitPane?: (input: {
    tabId: string;
    targetPaneId: string;
    position: "left" | "right" | "top" | "bottom";
  }) => void;
}

function makeLayout(paneId: string, ids: string[]): WorkspaceLayout {
  return {
    focusedPaneId: paneId,
    root: {
      kind: "pane",
      pane: { id: paneId, tabIds: ids, focusedTabId: ids[0] ?? null },
    },
  };
}

function makeUiTabs(ids: string[]): WorkspaceTab[] {
  return ids.map((id) => ({ tabId: id, target: { kind: "new_tab" }, createdAt: 0 }));
}

async function renderStrip(
  ids: string[],
  overrides: Partial<TabStripProps> = {},
  drag?: DragCallbacks,
  pointerSource: PointerCapabilitiesSource = FINE_POINTER_SOURCE,
) {
  const width = overrides.availableWidth ?? 600;
  const paneId = overrides.paneId;
  container.style.width = `${width}px`;
  const strip = (
    <TabStrip
      {...DEFAULT_TEST_TAB_STRIP_PROPS}
      tabs={ids.map((id) => createTestTabStripItem(id, id === "c"))}
      resolvePresentation={resolveTestPresentation}
      availableWidth={width}
      {...overrides}
    />
  );

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <PointerCapabilitiesProvider value={pointerSource}>
            <CoreActionsProvider>
              <PortalProvider>
                <DragProvider>
                  {paneId ? (
                    <WorkspaceTabDragScope
                      layout={makeLayout(paneId, ids)}
                      explorerSidebarPaneId={null}
                      allowCrossPane
                      workspace={workspaceRef("server-a", "workspace-a")}
                      uiTabs={makeUiTabs(ids)}
                      onMoveTabToPane={drag?.onMoveTabToPane ?? NOOP}
                      onReorderTabsInPane={drag?.onReorderTabsInPane ?? NOOP}
                      onSplitPane={drag?.onSplitPane ?? NOOP}
                    >
                      {strip}
                    </WorkspaceTabDragScope>
                  ) : (
                    strip
                  )}
                </DragProvider>
              </PortalProvider>
            </CoreActionsProvider>
          </PointerCapabilitiesProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  await expect.element(page.getByTestId(`workspace-tab-${ids[0]}`)).toBeVisible();
}

const chip = (id: string) => page.getByTestId(`workspace-tab-${id}`);
const closeButton = (id: string) => page.getByTestId(`workspace-new-tab-close-${id}`);
/** Whether the close button is drawn and takes the pointer; it stays mounted while hidden. */
function isCloseShown(id: string): boolean {
  const button = closeButton(id).element();
  const { x, y, width, height } = button.getBoundingClientRect();
  return (
    button.checkVisibility({ opacityProperty: true }) &&
    button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  );
}

const closeScrim = (id: string) =>
  document.querySelector(`[data-testid="tab-trailing-scrim-${id}"]`);

function labelRect(id: string): { element: HTMLElement; rect: DOMRect } {
  const chipElement = chip(id).element() as HTMLElement;
  const walker = document.createTreeWalker(chipElement, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode();
  if (!textNode || !textNode.parentElement) {
    throw new Error(`No label text node found in tab ${id}`);
  }
  const range = document.createRange();
  range.selectNodeContents(textNode);
  return { element: textNode.parentElement, rect: range.getBoundingClientRect() };
}

const NAME_WORDS = ["Food", "scan:", "wrong", "weights", "of", "Vietnamese", "dishes"];
/** The widest a tab gets for a long name. */
const LONG_NAME_WIDTH = 280;
/** The room the row keeps round its tabs and the New tab button. */
const ROW_SPARE = 24;

/** How the tabs stand in a pane of this width when every one carries this name. */
async function readTabs(name: string, count: number, availableWidth: number) {
  const ids = Array.from({ length: count }, (_, index) => `t${index}`);
  await renderStrip(ids, {
    resolvePresentation: createTestTabPresentationResolver(
      Object.fromEntries(ids.map((id) => [id, name])),
    ),
    availableWidth,
  });
  const tab = chip(ids[0]).element();
  const label = [...tab.querySelectorAll<HTMLElement>("*")].find(
    (element) => element.children.length === 0 && element.textContent === name,
  );
  if (!label) throw new Error("The tab has no name");
  return {
    isCut: label.scrollWidth > label.clientWidth,
    /** The room between the name and the close button; below zero they lie on each other. */
    beforeClose:
      closeButton(ids[0]).element().getBoundingClientRect().left -
      label.getBoundingClientRect().right,
    width: tab.getBoundingClientRect().width,
    room:
      page.getByTestId("workspace-tabs-row").element().getBoundingClientRect().right -
      page.getByTestId("workspace-new-tab-button").element().getBoundingClientRect().right,
  };
}

it("rule: a tab's name is cut only when the bar has no room left or the name is very long", async () => {
  await assertProperty(
    asyncProperty(
      array(constantFrom(...NAME_WORDS), { minLength: 1, maxLength: 9 }),
      integer({ min: 1, max: 6 }),
      integer({ min: 320, max: 1400 }),
      boolean(),
      async (words, count, availableWidth, isTouch) => {
        screenKind.isTouch = isTouch;
        const { isCut, width, room, beforeClose } = await readTabs(
          words.join(" "),
          count,
          availableWidth,
        );
        // On a touch screen the close button always shows, so the name must end before it.
        if (isTouch) expect(beforeClose).toBeGreaterThanOrEqual(0);
        if (isCut && width < LONG_NAME_WIDTH - 1) {
          expect(room).toBeLessThan(ROW_SPARE + count);
        }
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("rule: a screen reader finds the tabs in one list with the open one marked, and Space opens one", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 1, max: 6 }),
      nat(5),
      nat(5),
      integer({ min: 320, max: 1400 }),
      async (count, openAt, pickedAt, availableWidth) => {
        const ids = Array.from({ length: count }, (_, index) => `t${index}`);
        const [open, picked] = [ids[openAt % count]!, ids[pickedAt % count]!];
        const onSelect = vi.fn();
        await renderStrip(ids, {
          tabs: ids.map((id) => createTestTabStripItem(id, id === open)),
          availableWidth,
          onSelect,
        });
        const lists = [...container.querySelectorAll('[role="tablist"]')];
        expect(lists).toHaveLength(1);
        const tabs = [...lists[0]!.querySelectorAll<HTMLElement>('[role="tab"]')];
        expect(tabs.map((tab) => tab.dataset.testid)).toEqual(
          ids.map((id) => `workspace-tab-${id}`),
        );
        expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(
          ids.map((id) => String(id === open)),
        );
        act(() => (chip(picked).element() as HTMLElement).focus());
        await userEvent.keyboard("[Space]");
        expect(onSelect.mock.calls).toEqual([[picked]]);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("shows the whole name of one tab in an empty bar", async () => {
  expect((await readTabs("Food scan: wrong weights", 1, 700)).isCut).toBe(false);
});

describe("TabStrip", () => {
  it("draws the tabs it is given and reports selection and close by tab id", async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    await renderStrip(["a", "b", "c"], { onSelect, onClose });

    await expect.element(chip("b")).toHaveTextContent("Tab b");
    await expect.element(chip("b")).toHaveAttribute("aria-selected", "false");
    await expect.element(chip("c")).toHaveAttribute("aria-selected", "true");

    await chip("b").click();
    expect(onSelect.mock.calls).toEqual([["b"]]);

    await userEvent.hover(chip("a"));
    await closeButton("a").click();
    expect(onClose.mock.calls).toEqual([["a"]]);
    expect(onSelect.mock.calls).toEqual([["b"]]);
  });

  it("shows the close control of the hovered tab, including while the pointer is on it", async () => {
    await renderStrip(["a", "b", "c"]);
    await userEvent.hover(chip("a"));
    await expect.poll(() => isCloseShown("a")).toBe(true);
    expect(isCloseShown("b")).toBe(false);

    await userEvent.hover(closeButton("a"));
    await expect.poll(() => isCloseShown("a")).toBe(true);

    await userEvent.hover(chip("b"));
    await expect.poll(() => isCloseShown("b")).toBe(true);
    expect(isCloseShown("a")).toBe(false);
  });

  it("renders only the affected tabs when the active tab changes in a shared drag scope", async () => {
    const ids = ["a", "b", "c"];
    const tabs = ids.map((id) => createTestTabStripItem(id, false).tab);
    const withActive = (activeId: string) =>
      tabs.map((tab) => ({ tab, isActive: tab.tabId === activeId, isClosing: false }));
    const rendered: string[] = [];
    const resolvePresentation: TabStripProps["resolvePresentation"] = (tab, render) => {
      rendered.push(tab.tabId);
      return resolveTestPresentation(tab, render);
    };
    const overrides = { paneId: "pane", resolvePresentation };
    await renderStrip(ids, { ...overrides, tabs: withActive("c") });

    rendered.length = 0;
    await renderStrip(ids, { ...overrides, tabs: withActive("b") });
    await expect.element(chip("b")).toHaveAttribute("aria-selected", "true");
    expect(rendered.sort()).toEqual(["b", "c"]);
  });

  it("caps long titles at their share of the row, shrinks mixed titles within a fitting pane, and scrolls below the minimum fit boundary", async () => {
    const resolvePresentation = createTestTabPresentationResolver({
      short: "Hi",
      longA: "Performance Lead workspace switching blank frame investigation",
      longB: "Security Lead workspace audit and verification notes",
    });
    const ids = ["short", "longA", "longB"];
    const row = () => page.getByTestId("workspace-tabs-row").element();
    const scroll = () => page.getByTestId("workspace-tabs-scroll").element();
    const addButton = () => page.getByTestId("workspace-new-tab-button").element();

    // 1. Wide pane: short chip stays near its natural width (>= 64, < 160), long chips cap at 280,
    // and the inline add button fits inside the row with zero horizontal overflow.
    await renderStrip(ids, { resolvePresentation, availableWidth: 600 });
    const wideShort = chip("short").element().getBoundingClientRect().width;
    const wideLongA = chip("longA").element().getBoundingClientRect().width;
    const wideLongB = chip("longB").element().getBoundingClientRect().width;
    expect(wideShort).toBeGreaterThanOrEqual(63.5);
    expect(wideShort).toBeLessThan(120);
    expect(wideLongA).toBeLessThanOrEqual(280.5);
    expect(wideLongA).toBeGreaterThanOrEqual(155);
    expect(wideLongB).toBeLessThanOrEqual(280.5);
    expect(addButton().getBoundingClientRect().right).toBeLessThanOrEqual(
      row().getBoundingClientRect().right + 1,
    );
    expect(scroll().scrollWidth).toBeLessThanOrEqual(scroll().clientWidth + 1);

    // 2. Tight fitting pane (3 tabs >= 64px each + gaps + inline add): long chips shrink
    // proportionally while staying >= 64px, and the inline add button stays inside the row.
    await renderStrip(ids, { resolvePresentation, availableWidth: 320 });
    const tightShort = chip("short").element().getBoundingClientRect().width;
    const tightLongA = chip("longA").element().getBoundingClientRect().width;
    const tightLongB = chip("longB").element().getBoundingClientRect().width;
    expect(tightShort).toBeGreaterThanOrEqual(63.5);
    expect(tightLongA).toBeGreaterThanOrEqual(63.5);
    expect(tightLongA).toBeLessThan(150);
    expect(tightLongB).toBeGreaterThanOrEqual(63.5);
    expect(tightLongB).toBeLessThan(150);
    expect(addButton().getBoundingClientRect().right).toBeLessThanOrEqual(
      row().getBoundingClientRect().right + 1,
    );
    expect(scroll().scrollWidth).toBeLessThanOrEqual(scroll().clientWidth + 1);

    // 3. Below minimum fit boundary (200px for 3 tabs): switches to horizontal scroll at natural
    // widths and keeps the add button reachable in the toolbar.
    await renderStrip(ids, { resolvePresentation, availableWidth: 200 });
    expect(scroll().scrollWidth).toBeGreaterThan(scroll().clientWidth);
    expect(chip("longA").element().getBoundingClientRect().width).toBeGreaterThanOrEqual(155);
    expect(addButton().getBoundingClientRect().right).toBeLessThanOrEqual(
      row().getBoundingClientRect().right + 1,
    );
    await expect.element(page.getByTestId("workspace-new-tab-button")).toBeVisible();
  });

  it("drops a dragged tab past its neighbor after resizing the rail", async () => {
    const ids = ["a", "b", "c"];
    const resolvePresentation = createTestTabPresentationResolver({
      a: "A long tab title to shrink",
      b: "Another long tab title to shrink",
    });
    const reorders: Array<{ paneId: string; tabIds: string[] }> = [];
    const render = (availableWidth: number) =>
      renderStrip(
        ids,
        { paneId: "pane", resolvePresentation, availableWidth },
        { onReorderTabsInPane: (paneId, tabIds) => reorders.push({ paneId, tabIds }) },
      );

    await render(800);
    const chipARect = chip("a").element().getBoundingClientRect();
    const pointerY = chipARect.top + chipARect.height / 2;
    const pointer = (target: EventTarget, type: string, x: number) =>
      act(() => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            isPrimary: true,
            pointerId: 1,
            pointerType: "mouse",
            button: 0,
            clientX: x,
            clientY: pointerY,
          }),
        );
      });

    pointer(chip("a").element(), "pointerdown", chipARect.left + 12);
    pointer(window, "pointermove", chipARect.left + 24);
    await expect.element(page.getByTestId("workspace-tab-drag-ghost")).toBeVisible();

    const left = () => chip("b").element().getBoundingClientRect().left;
    const before = left();
    await render(280);
    expect(left()).toBeLessThan(before);

    // Wait for the resized chip's layout update to propagate, then drop past b's midpoint.
    const bRect = chip("b").element().getBoundingClientRect();
    const dropX = bRect.left + bRect.width * 0.75;
    await expect
      .poll(() => {
        pointer(window, "pointermove", dropX);
        return (
          document.querySelector('[data-testid="workspace-tabs-scroll-insertion-indicator"]') !==
          null
        );
      })
      .toBe(true);
    pointer(window, "pointerup", dropX);
    expect(reorders).toEqual([{ paneId: "pane", tabIds: ["b", "a", "c"] }]);
  });

  it("activates chip on Enter, closes from Close button on Enter/Space without lifting, and reorders on Space/Arrow/Enter/Escape", async () => {
    const reorders: Array<{ paneId: string; tabIds: string[] }> = [];
    const onSelect = vi.fn();
    const onClose = vi.fn();
    await renderStrip(
      ["a", "b", "c"],
      { paneId: "pane", availableWidth: 800, onSelect, onClose },
      { onReorderTabsInPane: (paneId, tabIds) => reorders.push({ paneId, tabIds }) },
    );

    // Focusing an unselected tab chip and pressing Enter activates it without lifting.
    act(() => (chip("b").element() as HTMLElement).focus());
    await userEvent.keyboard("[Enter]");
    expect(onSelect).toHaveBeenCalledWith("b");
    expect(
      document.querySelector('[data-testid="workspace-tabs-scroll-insertion-indicator"]'),
    ).toBeNull();

    // Focusing the tab Close button and pressing Enter or Space closes without lifting.
    const closeA = page.getByTestId("workspace-new-tab-close-a").element() as HTMLElement;
    act(() => closeA.focus());
    await userEvent.keyboard("[Enter]");
    await userEvent.keyboard("[Space]");
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledWith("a");
    expect(
      document.querySelector('[data-testid="workspace-tabs-scroll-insertion-indicator"]'),
    ).toBeNull();
    expect(reorders).toEqual([]);

    // Space on the tab chip lifts it; ArrowRight previews; Escape cancels without reordering.
    act(() => (chip("a").element() as HTMLElement).focus());
    await userEvent.keyboard("[Space]");
    await userEvent.keyboard("[ArrowRight]");
    await expect
      .poll(
        () =>
          document.querySelector('[data-testid="workspace-tabs-scroll-insertion-indicator"]') !==
          null,
      )
      .toBe(true);
    await userEvent.keyboard("[Escape]");
    expect(
      document.querySelector('[data-testid="workspace-tabs-scroll-insertion-indicator"]'),
    ).toBeNull();
    expect(reorders).toEqual([]);

    // Space -> ArrowRight -> Enter commits the reorder.
    await userEvent.keyboard("[Space]");
    await userEvent.keyboard("[ArrowRight]");
    await userEvent.keyboard("[Enter]");
    expect(reorders).toEqual([{ paneId: "pane", tabIds: ["b", "a", "c"] }]);
  });

  it("reserves space for the always-visible close button on touch so short labels do not clip or overlap", async () => {
    const labels: Record<string, string> = {
      zsh: "zsh",
      diff: "Diff",
      chat: "Chat",
      newTab: "New tab",
      modified: "Diff",
      long: "Performance Lead workspace switching blank frame investigation",
    };
    const ids = Object.keys(labels);
    const baseResolve = createTestTabPresentationResolver(labels);
    const resolvePresentation: TabStripProps["resolvePresentation"] = (tab, render) =>
      baseResolve(tab, (presentation, name) =>
        render({ ...presentation, modified: tab.tabId === "modified" }, name),
      );

    await renderStrip(
      ids,
      { resolvePresentation, availableWidth: 900 },
      undefined,
      TOUCH_POINTER_SOURCE,
    );

    for (const id of ids) {
      expect(isCloseShown(id)).toBe(true);
      const chipBox = chip(id).element().getBoundingClientRect();
      const closeBox = closeButton(id).element().getBoundingClientRect();
      const { element: labelEl, rect: textBox } = labelRect(id);

      // The close button stays inside its chip.
      expect(closeBox.left).toBeGreaterThanOrEqual(chipBox.left);
      expect(closeBox.right).toBeLessThanOrEqual(chipBox.right + 0.5);
      // The rendered label container never extends under the always-visible close button.
      expect(labelEl.getBoundingClientRect().right).toBeLessThanOrEqual(closeBox.left + 0.5);

      if (id === "modified") {
        const modifiedDot = page.getByTestId(`workspace-tab-modified-${id}`).element();
        expect(modifiedDot.getBoundingClientRect().right).toBeLessThanOrEqual(closeBox.left + 0.5);
      }

      if (id !== "long") {
        // Short labels fit completely without overlap or ellipsis truncation.
        expect(textBox.right).toBeLessThanOrEqual(closeBox.left + 0.5);
        expect(labelEl.scrollWidth).toBeLessThanOrEqual(labelEl.clientWidth + 0.5);
        expect(chipBox.width).toBeLessThan(160);
      } else {
        // Long labels still stop at their share of the row and truncate cleanly before the close button.
        expect(chipBox.width).toBeLessThanOrEqual(160.5);
        expect(labelEl.scrollWidth).toBeGreaterThan(labelEl.clientWidth);
      }

      // No scrim overlay should fade over the label when the close button has reserved space.
      expect(closeScrim(id)).toBeNull();
    }

    // Even in a tight split pane that caps tabs near the minimum width, text stops before close.
    await renderStrip(
      ["zsh", "diff", "chat", "newTab"],
      { resolvePresentation, availableWidth: 320 },
      undefined,
      TOUCH_POINTER_SOURCE,
    );
    for (const id of ["zsh", "diff", "chat", "newTab"]) {
      const chipBox = chip(id).element().getBoundingClientRect();
      const closeBox = closeButton(id).element().getBoundingClientRect();
      const { element: labelEl } = labelRect(id);
      expect(closeBox.right).toBeLessThanOrEqual(chipBox.right + 0.5);
      expect(labelEl.getBoundingClientRect().right).toBeLessThanOrEqual(closeBox.left + 0.5);
    }
  });

  it("keeps desktop pointer short tab sizing compact without permanently reserving close-button space", async () => {
    const labels: Record<string, string> = {
      zsh: "zsh",
      diff: "Diff",
    };
    const resolvePresentation = createTestTabPresentationResolver(labels);

    // Move any pointer left over from an earlier test away from the tab strip.
    await userEvent.hover(document.body, {
      position: { x: 800, y: 400 },
    });
    await renderStrip(
      ["zsh", "diff"],
      { resolvePresentation, availableWidth: 600 },
      undefined,
      FINE_POINTER_SOURCE,
    );

    expect(isCloseShown("zsh")).toBe(false);
    expect(isCloseShown("diff")).toBe(false);
    expect(getComputedStyle(chip("zsh").element()).paddingRight).toBe("8px");
    expect(getComputedStyle(chip("diff").element()).paddingRight).toBe("8px");

    await userEvent.hover(chip("zsh"));
    await expect.poll(() => isCloseShown("zsh")).toBe(true);
    expect(getComputedStyle(chip("zsh").element()).paddingRight).toBe("8px");
    expect(closeScrim("zsh")).not.toBeNull();
  });
});
