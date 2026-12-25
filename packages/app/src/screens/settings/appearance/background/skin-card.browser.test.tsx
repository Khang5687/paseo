import { assert as assertProperty, integer, property } from "fast-check";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { FilePanelLoading } from "@/file-panels/loading";
import { blendOver, contrastRatio, parseColor } from "@/skins/contrast";
import { NoneCard } from "./skin-card";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// WCAG 1.4.11: a graphic keeps 3:1 against what is behind it.
const GRAPHIC_CONTRAST = 3;
const IMAGES = [
  { image: "white", color: { r: 255, g: 255, b: 255 } },
  { image: "black", color: { r: 0, g: 0, b: 0 } },
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function noop() {}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function edges(element: Element) {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
}

function boxWith(child: React.ReactNode, testID: string, style: React.CSSProperties) {
  return (
    <div data-testid={testID} style={style}>
      {child}
    </div>
  );
}

it("rule: what waits is covered whole, on a background card and in a file tab of any size", () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  assertProperty(
    property(integer({ min: 60, max: 900 }), integer({ min: 60, max: 900 }), (width, height) => {
      const card = <NoneCard selected={false} pending onPress={noop} onPreviewCancel={noop} />;
      act(() =>
        root?.render(
          <>
            {boxWith(card, "card", { width })}
            {boxWith(<FilePanelLoading />, "file", { position: "relative", width, height })}
          </>,
        ),
      );
      const dim = container?.querySelector(
        '[data-testid="card"] [role="progressbar"]',
      )?.parentElement;
      const loading = container?.querySelector('[data-testid="file-preview-loading"]');
      if (!dim?.parentElement || !loading?.parentElement) throw new Error("nothing is waiting");
      expect(edges(loading)).toEqual(edges(loading.parentElement));
      const preview = dim.parentElement;
      expect(Math.abs(dim.clientWidth - preview.clientWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(dim.clientHeight - preview.clientHeight)).toBeLessThanOrEqual(1);
      expect(preview.clientHeight).toBeGreaterThan(20);
    }),
    { numRuns: 25 },
  );
});

describe("a background card that is still being applied", () => {
  it.each(IMAGES)("shows its spinner over a $image image in the light theme", ({ color }) => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root?.render(<NoneCard selected={false} pending onPress={noop} onPreviewCancel={noop} />),
    );
    const spinner = container.querySelector('[role="progressbar"]');
    const arc = [...(spinner?.querySelectorAll("circle") ?? [])].at(-1);
    const overlay = spinner?.parentElement;
    if (!arc || !overlay) throw new Error("no spinner on the pending card");

    const dim = parseColor(getComputedStyle(overlay).backgroundColor);
    const behind = blendOver(dim, color, dim.a);
    const spinnerColor = parseColor(getComputedStyle(arc).stroke);
    expect(contrastRatio(spinnerColor, behind)).toBeGreaterThanOrEqual(GRAPHIC_CONTRAST);
  });
});
