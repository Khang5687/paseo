import React, { act, Fragment, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { PictureStage } from "@/components/picture-stage";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { WindowLayoutProvider } from "@/window-layout";
import { BeforeAfterView } from "./before-after";
import { useCompareViewStore } from "./compare-view";
import type { PairPicture, PicturePair } from "./pair";

const PHONE = { width: 540, height: 1188 };
const WIDE = { width: 1600, height: 900 };

async function picture(size: { width: number; height: number }, color: string) {
  const canvas = new OffscreenCanvas(size.width, size.height);
  const context = canvas.getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, size.width, size.height);
  const url = URL.createObjectURL(await canvas.convertToBlob({ type: "image/png" }));
  return { url, size } satisfies PairPicture;
}

let root: Root;
let host: HTMLDivElement;
const onClose = vi.fn();

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
function rect(id: string): DOMRect {
  const element = byTestId(id);
  if (!element) throw new Error(`${id} is not there`);
  return element.getBoundingClientRect();
}
/** The box a picture is drawn in, zoom included. */
function pictureBox(side: "before" | "after"): DOMRect {
  const image = byTestId(`markup-compare-${side}`)?.querySelector("img");
  if (!image) throw new Error(`no ${side} picture`);
  return image.getBoundingClientRect();
}
const isShown = (side: "before" | "after") =>
  getComputedStyle(byTestId(`markup-compare-${side}`)!).opacity === "1";
/** Where the before stops, from the left of the pictures' area. */
const splitAt = () => rect("markup-compare-before").width;

async function settle() {
  await act(async () => {
    for (let frame = 0; frame < 4; frame += 1) await nextFrame();
  });
}

async function phonePair(changes: Partial<PicturePair>): Promise<PicturePair> {
  return {
    before: await picture(PHONE, "#a33"),
    after: await picture(PHONE, "#3a3"),
    shotSentAt: null,
    sameShape: true,
    ...changes,
  };
}

async function openPair(
  pair: Partial<PicturePair> = {},
  window = { width: 360, height: 792 },
  Around: ComponentType<{ children: ReactNode }> = Fragment,
) {
  await page.viewport(window.width, window.height);
  const full = await phonePair(pair);
  await act(async () => {
    root.render(
      <CoreRegistriesProvider>
        <SafeAreaProvider>
          <WindowLayoutProvider>
            <Around>
              <BeforeAfterView pair={full} onClose={onClose} onMarkUp={null} />
            </Around>
          </WindowLayoutProvider>
        </SafeAreaProvider>
      </CoreRegistriesProvider>,
    );
  });
  await vi.waitFor(() => pictureBox("after"));
  await settle();
}

async function zoomIn(times = 3) {
  const box = rect("markup-compare-canvas");
  for (let index = 0; index < times; index += 1) {
    byTestId("markup-compare-canvas")!.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -100,
        clientX: box.left + box.width * 0.25,
        clientY: box.top + box.height * 0.25,
      }),
    );
  }
  await settle();
}

/** A mouse drag, in steps as a hand makes it. */
async function drag(id: string, by: { x: number; y: number }) {
  const box = rect(id);
  const from = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  // The pressed element keeps the pointer, also when it moves out from under where it began.
  const target = document.elementFromPoint(from.x, from.y)!;
  const send = (type: string, part: number) => {
    const x = from.x + by.x * part;
    const y = from.y + by.y * part;
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  };
  // A synthetic pointer cannot be captured; the events already go to the pressed element.
  const capture = vi.spyOn(Element.prototype, "setPointerCapture").mockImplementation(() => {});
  await act(async () => {
    send("pointerdown", 0);
    for (let step = 1; step <= 5; step += 1) {
      send("pointermove", step / 5);
      await nextFrame();
    }
    send("pointerup", 1);
  });
  capture.mockRestore();
  await settle();
}

async function choose(view: "slide" | "flip" | "both") {
  await act(async () => byTestId(`markup-compare-${view}`)!.click());
  await settle();
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  useCompareViewStore.setState({ view: "slide" });
  onClose.mockReset();
  host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await page.viewport(1280, 800);
  vi.unstubAllGlobals();
});

describe("before and after", () => {
  it("lays both pictures on the same spot, and zooms and moves them together", async () => {
    await openPair();
    const fitted = pictureBox("after");
    expect(pictureBox("before")).toEqual(fitted);

    await zoomIn();
    const zoomed = pictureBox("after");
    expect(zoomed.width).toBeGreaterThan(fitted.width * 1.8);
    expect(pictureBox("before")).toEqual(zoomed);

    await drag("markup-compare-canvas", { x: -30, y: -40 });
    expect(pictureBox("after").left).toBeCloseTo(zoomed.left - 30, 0);
    expect(pictureBox("before")).toEqual(pictureBox("after"));
  });

  it("moves the split only by its handle, which keeps its size and stays on screen when zoomed", async () => {
    await openPair();
    const handle = rect("markup-compare-handle");
    expect(Math.min(handle.width, handle.height)).toBeGreaterThanOrEqual(44);
    expect(splitAt()).toBeCloseTo(180, 0);

    await drag("markup-compare-canvas", { x: 60, y: 0 });
    expect(splitAt()).toBeCloseTo(180, 0);

    await zoomIn();
    expect(rect("markup-compare-handle")).toEqual(handle);
    await drag("markup-compare-handle", { x: 60, y: 0 });
    expect(splitAt()).toBeCloseTo(240, 0);
    expect(byTestId("markup-compare-handle")?.getAttribute("aria-valuenow")).toBe("67");

    await drag("markup-compare-handle", { x: 400, y: 0 });
    expect(splitAt()).toBe(360);
    expect(rect("markup-compare-handle").right).toBeLessThanOrEqual(360);
  });

  it("flips in place on every tap, keeps the zoom, and names the picture shown", async () => {
    await openPair({ shotSentAt: new Date(2026, 0, 2, 14, 2).getTime() });
    await zoomIn();
    const zoomed = pictureBox("after");
    await choose("flip");
    expect(pictureBox("after")).toEqual(zoomed);
    expect([isShown("before"), isShown("after")]).toEqual([false, true]);

    await act(async () => byTestId("markup-compare-canvas")!.click());
    expect([isShown("before"), isShown("after")]).toEqual([true, false]);
    expect(pictureBox("before")).toEqual(zoomed);
    expect(byTestId("markup-compare-flip-label")?.getAttribute("aria-label")).toMatch(
      /^Your shot, /,
    );
    await userEvent.dblClick(byTestId("markup-compare-canvas")!);
    expect(isShown("before")).toBe(true);
    expect(pictureBox("before")).toEqual(zoomed);
  });

  it("shows pictures of two shapes whole, without a split, one above the other on a phone", async () => {
    await openPair({ after: await picture(WIDE, "#3a3"), sameShape: false });
    expect(byTestId("markup-compare-slide")).toBeNull();
    expect(byTestId("markup-compare-handle")).toBeNull();
    expect([isShown("before"), isShown("after")]).toEqual([false, true]);
    const flipped = pictureBox("after");
    expect(flipped.width / flipped.height).toBeCloseTo(WIDE.width / WIDE.height, 1);

    await choose("both");
    const before = pictureBox("before");
    const after = pictureBox("after");
    expect(before.width / before.height).toBeCloseTo(PHONE.width / PHONE.height, 1);
    expect(after.width / after.height).toBeCloseTo(WIDE.width / WIDE.height, 1);
    expect(before.bottom).toBeLessThanOrEqual(after.top);
    expect([isShown("before"), isShown("after")]).toEqual([true, true]);
  });

  it("puts a wide window's pictures side by side and zooms the same spot in both", async () => {
    await openPair({}, { width: 1280, height: 800 });
    await choose("both");
    const half = rect("markup-compare-canvas").width / 2;
    expect(pictureBox("after").left).toBeCloseTo(pictureBox("before").left + half, 0);
    await zoomIn(6);
    const before = pictureBox("before");
    const after = pictureBox("after");
    expect(before.width).toBeGreaterThan(half);
    expect([after.left - before.left, after.top - before.top]).toEqual([half, 0]);
    expect(after.width).toBeCloseTo(before.width, 1);
  });

  it("opens the way chosen last, where the pair allows it", async () => {
    await openPair();
    await choose("flip");
    act(() => root.unmount());
    root = createRoot(host);
    await openPair();
    expect(byTestId("markup-compare-handle")).toBeNull();
    useCompareViewStore.setState({ view: "both" });
    await settle();
    expect(byTestId("markup-compare-handle")).not.toBeNull();
  });

  it("answers to the keyboard: arrows move the split, space flips, Escape closes", async () => {
    await openPair();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await settle();
    expect(splitAt()).toBeCloseTo(216, 0);
    await choose("flip");
    await userEvent.keyboard(" ");
    await settle();
    expect(isShown("before")).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves the space bar to a button the keyboard is on", async () => {
    await openPair();
    await choose("flip");
    byTestId("markup-before-after-close")!.focus();
    await userEvent.keyboard(" ");
    await settle();
    expect(isShown("after")).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("takes no keys but Escape in half a screen, where he types beside it", async () => {
    await openPair({}, undefined, ({ children }) => (
      <PortalProvider>
        <PictureStage>
          <textarea data-testid="answer" />
          {children}
        </PictureStage>
      </PortalProvider>
    ));
    await choose("flip");
    const answer = byTestId("answer") as HTMLTextAreaElement;
    answer.focus();
    await userEvent.keyboard("make it{ArrowLeft} ");
    await settle();
    expect(answer.value).toBe("make i t");
    expect(isShown("after")).toBe(true);
  });
});
