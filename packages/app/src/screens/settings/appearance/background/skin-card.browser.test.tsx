import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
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
