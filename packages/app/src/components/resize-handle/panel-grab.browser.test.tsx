import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cdp, page } from "vitest/browser";
import {
  createNativePointerCapabilitiesSource,
  PointerCapabilitiesProvider,
  type PointerCapabilitiesSource,
} from "@/hooks/pointer-capabilities";
import { ResizableDockFrame } from "@/shell-layout/resizable-dock-frame";
import { swipe } from "@/test/resize";
import { useEdgeResize } from "./use-edge-resize";
import { useYieldEdge, YieldEdgeProvider } from "./yield-edge";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const TOUCH = createNativePointerCapabilitiesSource();
const MOUSE: PointerCapabilitiesSource = {
  getSnapshot: () => MOUSE_CAPABILITIES,
  subscribe: () => () => {},
  hasTouchPrimaryPointer: () => false,
};
const MOUSE_CAPABILITIES = { finePointer: true, touchScreen: false };

// The panel is 200x200, so its grip is centred on its right edge from y 56 to 144.
const BUTTON = { x: 182, y: 80 };
const LIST = { x: 185, y: 130 };

const SCROLLER_STYLE = { width: "100%", height: "100%", overflow: "auto" } as const;
const LONG_AND_WIDE_STYLE = { width: 800, height: 800 };
const GESTURE_PANEL_STYLE = { width: 200, height: 200 } as const;
const BUTTON_STYLE = { position: "absolute", top: 62, right: 0, width: 36, height: 36 } as const;

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await page.viewport(900, 600);
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  host = document.createElement("div");
  host.style.cssText =
    "position: fixed; top: 0; left: 0; width: 600px; height: 200px; display: flex; flex-direction: row;";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
});

const onPress = vi.fn();
const onResize = vi.fn();
const onHeld = vi.fn();

/** As the sidebar's rows do, which are dragged to be moved. */
function stopPointerDown(button: HTMLButtonElement | null) {
  button?.addEventListener("pointerdown", (event) => event.stopPropagation());
}

let takeFinger = () => {};

/** Stands for a row in the panel; `takeFinger` picks it up. */
function Row() {
  takeFinger = useYieldEdge();
  return null;
}

/** Picks the row up right after the next touch lands. */
function pickUpOnNextTouch() {
  host.addEventListener("pointerdown", () => setTimeout(takeFinger, 0), {
    capture: true,
    once: true,
  });
}

function useTestResize(enabled: boolean) {
  const resize = useEdgeResize({
    edge: "right",
    width: 200,
    enabled,
    clampWidth: (requested) => {
      "worklet";
      return Math.min(requested, 400);
    },
    onResize,
  });
  if (resize.pressed) onHeld();
  return resize;
}

/** The panel as iOS and Android have it: a gesture, and no touch events of the browser. */
function GesturePanel() {
  const resize = useTestResize(true);
  return (
    <GestureDetector gesture={resize.gesture}>
      <View onLayout={resize.onPanelLayout} style={GESTURE_PANEL_STYLE}>
        <YieldEdgeProvider value={resize.yieldFinger}>
          <Row />
        </YieldEdgeProvider>
      </View>
    </GestureDetector>
  );
}

function Panel({ enabled }: { enabled: boolean }) {
  const resize = useTestResize(enabled);
  return (
    <View>
      <ResizableDockFrame docked resize={resize} resizeHandleTestID="handle">
        <div data-testid="list" style={SCROLLER_STYLE}>
          <div style={LONG_AND_WIDE_STYLE} />
        </div>
        <button ref={stopPointerDown} type="button" onClick={onPress} style={BUTTON_STYLE}>
          Menu
        </button>
        <Row />
      </ResizableDockFrame>
    </View>
  );
}

async function render({
  pointer = TOUCH,
  enabled = true,
  panel = <Panel enabled={enabled} />,
}: { pointer?: PointerCapabilitiesSource; enabled?: boolean; panel?: ReactNode } = {}) {
  await act(async () =>
    root.render(<PointerCapabilitiesProvider value={pointer}>{panel}</PointerCapabilitiesProvider>),
  );
  for (const mock of [onPress, onResize, onHeld]) mock.mockClear();
}

function list(): HTMLElement {
  return host.querySelector<HTMLElement>('[data-testid="list"]')!;
}

/** Lets a late click, or a gesture that has yet to end, arrive. */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
}

function path(from: { x: number; y: number }, by: { x: number; y: number }) {
  return Array.from({ length: 11 }, (_, step) => ({
    x: from.x + (by.x * step) / 10,
    y: from.y + (by.y * step) / 10,
  }));
}

it("gives a tap on the grip to the button under it", async () => {
  await render();

  await swipe([BUTTON]);

  await expect.poll(() => onPress.mock.calls.length).toBe(1);
  expect(onHeld).not.toHaveBeenCalled();
  expect(onResize).not.toHaveBeenCalled();
});

it("does not hold the edge during a slow, unsteady press on the button", async () => {
  await render();

  const wobble = Array.from({ length: 50 }, (_, step) => ({
    x: BUTTON.x + (step % 4),
    y: BUTTON.y,
  }));
  await swipe(wobble);
  await settle();

  expect(onHeld).not.toHaveBeenCalled();
  expect(onResize).not.toHaveBeenCalled();
  expect(list().getBoundingClientRect().width).toBe(200);
});

it("resizes on a drag that starts on the button, and does not press it", async () => {
  await render();

  await swipe(path(BUTTON, { x: 100, y: 0 }));

  await expect.poll(() => onResize.mock.calls.length).toBe(1);
  expect(onResize.mock.calls[0][0]).toBeCloseTo(300, -1);
  expect(onHeld).toHaveBeenCalled();
  await settle();
  expect(onPress).not.toHaveBeenCalled();

  await swipe([BUTTON]);
  await expect.poll(() => onPress.mock.calls.length).toBe(1);
});

it("leaves the finger to a row that was picked up, until the next touch", async () => {
  await render();

  pickUpOnNextTouch();
  await swipe([BUTTON, BUTTON, ...path(BUTTON, { x: 100, y: 0 })]);
  await settle();
  expect(onHeld).not.toHaveBeenCalled();
  expect(onResize).not.toHaveBeenCalled();

  await swipe(path(BUTTON, { x: 100, y: 0 }));
  await expect.poll(() => onResize.mock.calls.length).toBe(1);
});

it("lets go of a resize when a row takes the finger halfway", async () => {
  await render();
  onHeld.mockImplementationOnce(() => setTimeout(takeFinger, 0));

  await swipe(path(BUTTON, { x: 200, y: 0 }));
  await settle();

  expect(onHeld).toHaveBeenCalled();
  expect(onResize).not.toHaveBeenCalled();
  expect(list().getBoundingClientRect().width).toBe(200);
});

it("scrolls the list on a drag down that leans sideways", async () => {
  await render();

  await swipe(path(LIST, { x: -70, y: -90 }));

  await expect.poll(() => list().scrollTop).toBeGreaterThan(0);
  await settle();
  expect(onHeld).not.toHaveBeenCalled();
  expect(onResize).not.toHaveBeenCalled();
});

it("resizes on a sideways drag from a list that could scroll that way", async () => {
  await render();

  await swipe(path(LIST, { x: -100, y: 0 }));

  await expect.poll(() => onResize.mock.calls.length).toBe(1);
  expect(onResize.mock.calls[0][0]).toBeCloseTo(100, -1);
  expect(list().scrollLeft).toBe(0);
});

it("scrolls the list on a drag down the grip", async () => {
  await render();

  await swipe(path(LIST, { x: 0, y: -100 }));

  await expect.poll(() => list().scrollTop).toBeGreaterThan(0);
  await settle();
  expect(onResize).not.toHaveBeenCalled();
});

it.each([
  { place: "above the grip", from: { x: 185, y: 20 } },
  { place: "further into the panel", from: { x: 150, y: 130 } },
])("leaves a sideways drag that starts $place to the list", async ({ from }) => {
  await render();

  await swipe(path(from, { x: -100, y: 0 }));

  await expect.poll(() => list().scrollLeft).toBeGreaterThan(0);
  await settle();
  expect(onResize).not.toHaveBeenCalled();
});

it("resizes after the panel could not be resized for a while", async () => {
  await render({ enabled: false });
  await swipe(path(BUTTON, { x: 100, y: 0 }));
  await settle();
  expect(onResize).not.toHaveBeenCalled();

  await render();
  await swipe(path(BUTTON, { x: 100, y: 0 }));
  await expect.poll(() => onResize.mock.calls.length).toBe(1);
});

it("resizes with the gesture of iOS and Android", async () => {
  await render({ panel: <GesturePanel /> });

  await swipe(path(LIST, { x: 100, y: 0 }));

  await expect.poll(() => onResize.mock.calls.length).toBe(1);
  expect(onResize.mock.calls[0][0]).toBeCloseTo(300, -1);
});

it("does not resize with that gesture on a drag down that leans sideways", async () => {
  await render({ panel: <GesturePanel /> });

  await swipe(path(LIST, { x: -70, y: -90 }));
  await settle();

  expect(onHeld).not.toHaveBeenCalled();
  expect(onResize).not.toHaveBeenCalled();
});

it("leaves the finger to a row with that gesture, until the next touch", async () => {
  await render({ panel: <GesturePanel /> });

  pickUpOnNextTouch();
  await swipe([LIST, LIST, ...path(LIST, { x: 100, y: 0 })]);
  await settle();
  expect(onHeld).not.toHaveBeenCalled();
  expect(onResize).not.toHaveBeenCalled();

  await swipe(path(LIST, { x: 100, y: 0 }));
  await expect.poll(() => onResize.mock.calls.length).toBe(1);
});

it("keeps the panel's content mounted when a mouse takes over", async () => {
  await render();
  const mounted = list();
  await render({ pointer: MOUSE });
  expect(list()).toBe(mounted);
});
