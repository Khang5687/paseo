import { cdp } from "vitest/browser";

export interface Point {
  x: number;
  y: number;
}
export type Hand = "touch" | "mouse";

export function middleOf(element: HTMLElement): Point {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
}

/** Converts a point in the test frame to the top page, which draws the frame scaled to fit. */
export function toPage({ x, y }: Point): Point {
  const frame = window.frameElement?.getBoundingClientRect();
  const scale = frame ? frame.width / window.innerWidth : 1;
  return { x: (frame?.left ?? 0) + x * scale, y: (frame?.top ?? 0) + y * scale };
}

/** Turns real touch input on or off for the page. */
export function setTouch(enabled: boolean): Promise<unknown> {
  return cdp().send("Emulation.setTouchEmulationEnabled", {
    enabled,
    ...(enabled ? { maxTouchPoints: 1 } : {}),
  });
}

/** One real press on a place, whatever lies there: a finger needs `setTouch(true)` first. */
export async function pressAt(hand: Hand, point: Point): Promise<void> {
  const at = toPage(point);
  if (hand === "touch") {
    await cdp().send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await cdp().send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    return;
  }
  const button = { ...at, button: "left", clickCount: 1 } as const;
  await cdp().send("Input.dispatchMouseEvent", { type: "mousePressed", ...button });
  await cdp().send("Input.dispatchMouseEvent", { type: "mouseReleased", ...button });
}
