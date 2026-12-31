import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { WindowLayoutProvider, WindowLayoutSurface } from "@/window-layout";
import { MermaidFenceHost } from "./host.web";
import type { MermaidIframeRuntime } from "./iframe-runtime.web";

void i18n;
vi.stubGlobal("React", React);
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** Mermaid draws in an iframe and reports the size of its drawing. Here the test picks the size. */
const drawing = vi.hoisted(() => ({ width: 0, height: 0 }));
vi.mock("./iframe-runtime.web", () => ({
  MermaidIframeRuntime({ request, onRendered }: Parameters<typeof MermaidIframeRuntime>[0]) {
    useEffect(() => {
      if (request) onRendered({ ...request, ...drawing });
    }, [onRendered, request]);
    return null;
  },
}));

const noToast: ToastApi = { show: () => () => {}, copied: () => {}, error: () => {} };
const FILL = { flex: 1 };
const NO_STYLE = {};
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

let drawn = 0;
async function draw(size: { width: number; height: number }, chatWidth: number, compact: boolean) {
  Object.assign(drawing, size);
  Object.assign(container.style, { display: "flex", width: `${chatWidth}px` });
  drawn += 1;
  await act(async () => {
    root.render(
      <WindowLayoutProvider>
        <WindowLayoutSurface compact={compact} style={FILL}>
          <ToastApiProvider api={noToast}>
            <MermaidFenceHost
              key={drawn}
              code={`graph TD\n  A --> B${drawn}`}
              phase="complete"
              inheritedStyles={NO_STYLE}
              textStyle={NO_STYLE}
            />
          </ToastApiProvider>
        </WindowLayoutSurface>
      </WindowLayoutProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(diagram().getBoundingClientRect().width).toBeGreaterThan(0);
    expect(buttons()).toHaveLength(5);
  });
}

const diagram = () => container.querySelector('[data-testid="mermaid-viewport-canvas"]')!;
const buttons = () => [
  ...container.querySelectorAll('[data-testid="zoomable-viewport-toolbar"] [role="button"]'),
];

function expectButtonsBesideDiagram() {
  const picture = diagram().getBoundingClientRect();
  const box = container.querySelector('[data-testid="mermaid-viewport"]')!.getBoundingClientRect();
  for (const button of buttons()) {
    const { top, right, bottom, left } = button.getBoundingClientRect();
    const covers =
      left < picture.right && right > picture.left && top < picture.bottom && bottom > picture.top;
    expect(covers).toBe(false);
    expect(top).toBeGreaterThanOrEqual(box.top);
    expect(left).toBeGreaterThanOrEqual(box.left);
  }
}

it("rule: no button lies over a diagram, whatever its size and the width of the chat", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 10, max: 3000 }),
      integer({ min: 10, max: 3000 }),
      integer({ min: 320, max: 1700 }),
      constantFrom(true, false),
      async (width, height, chatWidth, compact) => {
        await draw({ width, height }, chatWidth, compact);
        expectButtonsBesideDiagram();
      },
    ),
    { numRuns: 25 },
  );
});

it("keeps the buttons off a wide, low diagram on the phone", async () => {
  await draw({ width: 700, height: 90 }, 358, true);
  expectButtonsBesideDiagram();
  expect(diagram().getBoundingClientRect().height).toBe(90);
});
