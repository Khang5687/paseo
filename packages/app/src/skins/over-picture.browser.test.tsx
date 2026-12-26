import React, { act, type ReactNode } from "react";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ComposerTrackBar } from "@/composer/tracks";
import { CoreActionsProvider } from "@/core-actions";
import { i18n } from "@/i18n/i18next";
import { FloatingHeaderLayout } from "@/components/floating-header";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { TabStrip } from "@/screens/workspace/tabs/tab-strip";
import {
  createTestTabPresentationResolver,
  createTestTabStripItem,
  DEFAULT_TEST_TAB_STRIP_PROPS,
} from "@/screens/workspace/tabs/tab-strip-test-fixture";
import { applySkinSurfaces } from "./apply-surfaces";

/**
 * With a background picture, pages are see-through. Whatever dissolves content into the page or
 * cuts it out must leave the picture alone: paint in the page's own colour is a dark patch on it.
 * These tests measure the drawn pixels.
 */

type Pixel = readonly [red: number, green: number, blue: number];
/** Far from the page's colour in the dark and the light theme. */
const PICTURE: Pixel = [200, 120, 40];
const WHITE: Pixel = [255, 255, 255];
const queryClient = new QueryClient();
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.style.margin = "0";
  document.body.style.background = `rgb(${PICTURE.join()})`;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => applySkinSurfaces({ showBehindSidebar: true, showBehindContent: true }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.style.background = "";
  act(() => applySkinSurfaces(null));
});

function show(node: ReactNode) {
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <CoreActionsProvider>
            <MobilePanelsProvider>
              <PortalProvider>{node}</PortalProvider>
            </MobilePanelsProvider>
          </CoreActionsProvider>
        </QueryClientProvider>
      </I18nextProvider>,
    ),
  );
}

function box(testID: string): DOMRect {
  return page.getByTestId(testID).element().getBoundingClientRect();
}

async function drawnPixels() {
  const base64 = await page.screenshot({ save: false });
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2d canvas");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  // The runner scales the page to fit its own window.
  const scale = image.width / window.innerWidth;
  return (x: number, y: number): Pixel => {
    const at = (Math.floor(y * scale) * image.width + Math.floor(x * scale)) * 4;
    return [data[at], data[at + 1], data[at + 2]];
  };
}

/** How far a pixel is from the picture, in its worst channel. */
const distance = (pixel: Pixel) =>
  Math.max(...pixel.map((value, channel) => Math.abs(value - PICTURE[channel])));

/** How much of white content is still seen, or null when the pixel is no mix of it and the picture. */
function seen(pixel: Pixel): number | null {
  const shares = pixel.map((value, i) => (value - PICTURE[i]) / (WHITE[i] - PICTURE[i]));
  const [low, high] = [Math.min(...shares), Math.max(...shares)];
  return high - low < 0.06 ? (low + high) / 2 : null;
}

const HOST = { position: "relative", width: 300, height: 120 } as const;
const WHITE_PILL = { width: 200, flexShrink: 0, height: 32, backgroundColor: "#ffffff" };

it("fades the pills above the message box into the picture", async () => {
  show(
    <View style={HOST}>
      <ComposerTrackBar>
        <View style={WHITE_PILL} />
        <View style={WHITE_PILL} />
      </ComposerTrackBar>
    </View>,
  );
  const row = box("composer-track-scroll");
  await vi.waitFor(async () => {
    const pixelAt = await drawnPixels();
    const y = row.top + row.height / 2;
    const shares = [22, 16, 10, 4, 1].map((left) => seen(pixelAt(row.right - left, y)));
    expect(shares).not.toContain(null);
    expect(shares).toEqual(shares.toSorted((a, b) => b! - a!));
    expect(shares[0]).toBeGreaterThan(0.8);
    expect(shares.at(-1)).toBeLessThan(0.1);
  });
});

const TABS = ["a", "b", "c", "d"].map((id) => createTestTabStripItem(id, id === "b"));
const TABS_ROOM = { width: 240 };
const resolvePresentation = createTestTabPresentationResolver();

it.each(["surface", "sidebar"] as const)(
  "fades the tabs of a %s rail into the picture",
  async (rail) => {
    show(
      <View style={TABS_ROOM}>
        <TabStrip
          {...DEFAULT_TEST_TAB_STRIP_PROPS}
          tabs={TABS}
          resolvePresentation={resolvePresentation}
          rail={rail}
          availableWidth={200}
        />
      </View>,
    );
    const strip = box("workspace-tabs-scroll");
    expect(page.getByTestId("workspace-tabs-scroll").element().scrollWidth).toBeGreaterThan(
      strip.width,
    );
    await vi.waitFor(async () => {
      const pixelAt = await drawnPixels();
      const edge = Array.from({ length: Math.floor(strip.height) - 1 }, (_, row) =>
        distance(pixelAt(strip.right - 1, strip.top + row)),
      );
      expect(Math.max(...edge)).toBeLessThan(12);
    });
  },
);

const HEADER_HEIGHT = 60;
const PHONE = { width: 300, height: 400 };
const LONG_CHAT = { flex: 1, backgroundColor: "#ffffff" };
const HEADER_ROOM = { height: HEADER_HEIGHT };
const EMPTY_HEADER = <View style={HEADER_ROOM} />;

it("cuts the chat off under a phone's header without touching the picture", async () => {
  const insets: number[] = [];
  show(
    <View style={PHONE}>
      <FloatingHeaderLayout floating header={EMPTY_HEADER} headerHeight={HEADER_HEIGHT}>
        {(inset) => {
          insets.push(inset);
          return <View testID="chat" style={LONG_CHAT} />;
        }}
      </FloatingHeaderLayout>
    </View>,
  );
  // The list behind the header keeps its place, so art that loads late moves no message.
  expect(new Set(insets)).toEqual(new Set([HEADER_HEIGHT]));
  expect(box("chat").toJSON()).toMatchObject({ top: 0, height: PHONE.height });
  const pixelAt = await drawnPixels();
  const column = Array.from({ length: PHONE.height - 1 }, (_, y) => pixelAt(100, y));
  const under = column.slice(HEADER_HEIGHT + 2);
  expect(Math.max(...column.slice(0, HEADER_HEIGHT - 2).map(distance))).toBeLessThan(3);
  expect(under.every((pixel) => (seen(pixel) ?? 0) > 0.98)).toBe(true);
});
