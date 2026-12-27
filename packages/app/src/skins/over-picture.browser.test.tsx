import React, { act, type ReactNode } from "react";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Text, View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { SidebarBadge } from "@/components/sidebar/sidebar-badge";
import { StatusIcon } from "@/components/status-icon";
import { ComposerStatusLine } from "@/composer/status-line";
import { ComposerTrackBar, ComposerTrackPill } from "@/composer/tracks";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreActionsProvider } from "@/core-actions";
import { DragProvider } from "@/dnd";
import { i18n } from "@/i18n/i18next";
import { FloatingHeaderLayout } from "@/components/floating-header";
import { NeedsYouFooter } from "@/needs-you/chat-cards";
import { PanelLoading } from "@/panels/panel-loading";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { TabStrip } from "@/screens/workspace/tabs/tab-strip";
import {
  createTestTabPresentationResolver,
  createTestTabStripItem,
  DEFAULT_TEST_TAB_STRIP_PROPS,
} from "@/screens/workspace/tabs/tab-strip-test-fixture";
import { applySkinSurfaces } from "./apply-surfaces";
import { contrastRatio, parseColor } from "./contrast";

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
              <PortalProvider>
                <ToastProvider>
                  <DragProvider>{node}</DragProvider>
                </ToastProvider>
              </PortalProvider>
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

const SEGMENTS = [{ bucket: null, text: "3 waiting", suffix: "+2" }];

// The picture is dimmed until the text colour has 4.5 to 1 on it, in every theme; muted text gets
// only 3 to 1 (contrast.test.ts).
it("writes a phone's pills in the text colour while they stand on a picture", () => {
  const contrasts = () =>
    ["3 waiting", "+2"].map((text) => {
      const { color } = getComputedStyle(page.getByText(text, { exact: true }).element());
      return contrastRatio(parseColor(color), { r: 255, g: 255, b: 255 });
    });
  show(
    <ComposerStatusLine trailing={null}>
      <ComposerTrackBar>
        <ComposerTrackPill testID="pill" segments={SEGMENTS} panelTitle="">
          <Text>panel</Text>
        </ComposerTrackPill>
      </ComposerTrackBar>
    </ComposerStatusLine>,
  );
  const onPicture = contrasts();
  act(() => applySkinSurfaces(null));
  const onPage = contrasts();
  onPicture.forEach((contrast, index) => expect(contrast).toBeGreaterThan(onPage[index]! + 3));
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

const MARK_ROOM = { width: 60, height: 60, padding: 20 };
const MARK_OWNER = { width: 16, height: 16 };
const DOT_BADGE = { tone: "attention" } as const;
/** `middle`: where the mark's centre is. `size`: how wide its fill was drawn before there was a picture. */
const MARKS = [
  {
    name: "a failed chat's dot on a tab",
    middle: [34, 34],
    size: 6,
    mark: (
      <StatusIcon statusBucket="failed" backdrop="canvas">
        {null}
      </StatusIcon>
    ),
  },
  {
    name: "a working chat's ring in the sidebar",
    middle: [34, 34],
    size: null,
    mark: (
      <StatusIcon statusBucket="running" backdrop="canvasSidebar">
        {null}
      </StatusIcon>
    ),
  },
  {
    name: "a dot on a sidebar button",
    middle: [35, 19],
    size: 8,
    mark: <SidebarBadge badge={DOT_BADGE} placement="corner" />,
  },
];

/** How far a pixel is from every mix of the picture and one colour, in its worst channel. */
function offTheMix(pixel: Pixel, color: Pixel): number {
  const line = color.map((value, i) => value - PICTURE[i]);
  const along = pixel.reduce((sum, value, i) => sum + (value - PICTURE[i]) * line[i], 0);
  const share = along / line.reduce((sum, value) => sum + value * value, 0);
  return Math.max(...pixel.map((value, i) => Math.abs(value - PICTURE[i] - share * line[i])));
}

it.each(MARKS)("draws $name with no patch around it", async ({ middle: [x, y], size, mark }) => {
  show(
    <View style={MARK_ROOM}>
      <View style={MARK_OWNER}>{mark}</View>
    </View>,
  );
  const pixelAt = await drawnPixels();
  const color = pixelAt(x, y);
  expect(distance(color)).toBeGreaterThan(40);
  const around = Array.from({ length: 24 * 24 }, (_, i) =>
    pixelAt(x - 12 + (i % 24), y - 12 + Math.floor(i / 24)),
  );
  expect(Math.max(...around.map((pixel) => offTheMix(pixel, color)))).toBeLessThan(8);
  if (size === null) return;
  const across = Array.from({ length: 24 }, (_, i) => distance(pixelAt(x - 12 + i, y)));
  expect(across.filter((far) => far > 40).length).toBeLessThanOrEqual(size);
});

const PAGE_ROOM = { width: 390, height: 200 };
const NO_CHATS: [] = [];
const noAnswer = () => undefined;
const CLEAR_PAGES = [
  { name: "a panel that is loading", page: <PanelLoading testID="clear" /> },
  {
    name: "the send bar under the questions",
    page: <NeedsYouFooter chats={NO_CHATS} answerFor={noAnswer} total={2} answered={1} />,
  },
];

it.each(CLEAR_PAGES)("shows the picture through $name", async ({ page: content }) => {
  show(
    <View testID="clear-room" style={PAGE_ROOM}>
      {content}
    </View>,
  );
  const drawn = page.getByTestId("clear-room").element().firstElementChild!;
  const { left, right, top, bottom } = drawn.getBoundingClientRect();
  const pixelAt = await drawnPixels();
  const corners = [left + 2, right - 3].flatMap((x) =>
    [top + 3, bottom - 3].map((y) => distance(pixelAt(x, y))),
  );
  expect(Math.max(...corners)).toBeLessThan(3);
});
