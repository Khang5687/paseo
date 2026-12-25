import { PortalProvider } from "@gorhom/portal";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  record,
} from "fast-check";
import React, { act, useMemo, type CSSProperties, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cdp, page } from "vitest/browser";
import { createRegistriesRoot } from "@/core-actions/testing";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";

const GAP = 8;
/** Longer than the time a card waits before it closes, and its fade. */
const PAST_CLOSING_MS = 260;

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1000, 700);
  container = document.createElement("div");
  container.style.cssText = "position:fixed;left:0;right:0;";
  document.body.appendChild(container);
  root = createRegistriesRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** In short steps: React draws what a timer changed only when `act` ends. */
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= 20) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  }
}

/** A real mouse. The page draws the test's frame scaled to fit. */
async function moveMouse(x: number, y: number) {
  const frame = window.frameElement?.getBoundingClientRect();
  const scale = frame ? frame.width / window.innerWidth : 1;
  const place = { x: (frame?.left ?? 0) + x * scale, y: (frame?.top ?? 0) + y * scale };
  await act(() => cdp().send("Input.dispatchMouseEvent", { type: "mouseMoved", ...place }));
}

function box(testID: string): DOMRect | null {
  return document.querySelector(`[data-testid="${testID}"]`)?.getBoundingClientRect() ?? null;
}

/** Something with a size and no words. */
function Block({ width, height, testID }: { width: number; height: number; testID?: string }) {
  const style = useMemo<CSSProperties>(() => ({ width, height, flexShrink: 0 }), [width, height]);
  return <div data-testid={testID} style={style} />;
}

const TOOLBAR_STYLE: CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  // Room for a card on either side of the ring.
  padding: "0 220px",
};

const GROUP_STYLE: CSSProperties = { display: "flex" };

/** The upright line a card and its ring share. */
const LINE = {
  start: (rect: DOMRect) => rect.left,
  center: (rect: DOMRect) => rect.left + rect.width / 2,
  end: (rect: DOMRect) => rect.right,
};

/** A toolbar as the composer has it: buttons come and go after the ring, which moves with them. */
function Toolbar({
  buttons,
  ring,
  children,
}: {
  buttons: number[];
  ring: number;
  children: ReactNode;
}) {
  return (
    <div style={TOOLBAR_STYLE}>
      <div style={GROUP_STYLE}>
        <HoverCard>
          <HoverCardTrigger>
            <Block testID="ring" width={ring} height={ring} />
          </HoverCardTrigger>
          {children}
        </HoverCard>
        {buttons.map((width, index) => (
          // The buttons have nothing but their place.
          // eslint-disable-next-line react/no-array-index-key
          <Block key={index} width={width} height={10} />
        ))}
      </div>
    </div>
  );
}

test("rule: a card stays at the thing his mouse is on, also when that thing moves away under it", async () => {
  await assertProperty(
    asyncProperty(
      record({
        // Room for a card over it and under it.
        top: integer({ min: 240, max: 400 }),
        ring: integer({ min: 12, max: 48 }),
        width: integer({ min: 40, max: 200 }),
        height: integer({ min: 20, max: 220 }),
        placement: constantFrom("top" as const, "bottom" as const),
        alignment: constantFrom("start" as const, "center" as const, "end" as const),
      }),
      array(array(integer({ min: 20, max: 90 }), { maxLength: 4 }), {
        minLength: 2,
        maxLength: 4,
      }),
      async ({ top, ring, width, height, placement, alignment }, toolbars) => {
        await moveMouse(1, top > 350 ? 1 : 699);
        act(() => root.render(null));
        container.style.top = `${top}px`;
        const content = (
          <HoverCardContent placement={placement} alignment={alignment} offset={GAP} testID="card">
            <Block width={width} height={height} />
          </HoverCardContent>
        );
        const show = (buttons: number[]) =>
          act(() =>
            root.render(
              <PortalProvider>
                <Toolbar buttons={buttons} ring={ring}>
                  {content}
                </Toolbar>
              </PortalProvider>,
            ),
          );
        show(toolbars[0]);
        const start = box("ring")!;
        await moveMouse(start.left + ring / 2, start.top + ring / 2);

        for (const buttons of toolbars) {
          show(buttons);
          await wait(PAST_CLOSING_MS);
          const card = box("card");
          const at = box("ring")!;
          expect(card, "the card is open").not.toBeNull();
          // Over or under the ring with the gap between them, and in line with it.
          const gap = card!.top > at.top ? card!.top - at.bottom : at.top - card!.bottom;
          expect(gap).toBeCloseTo(GAP, 0);
          expect(LINE[alignment](card!)).toBeCloseTo(LINE[alignment](at), 0);
        }

        // And it goes when the mouse does.
        await moveMouse(1, top > 350 ? 1 : 699);
        await wait(PAST_CLOSING_MS);
        expect(box("card")).toBeNull();
      },
    ),
    { numRuns: 5 },
  );
}, 60_000);
