import { PortalProvider } from "@gorhom/portal";
import React, { act, useMemo, type CSSProperties, type ReactNode } from "react";
import { Text } from "react-native";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createRegistriesRoot } from "@/core-actions/testing";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

// On a busy page the browser has seen a trigger in several places before the app hears of the first.
// It then hands over all of them in one call, the oldest first.

let root: Root;
let container: HTMLDivElement;
/** What the browser has seen and the app has not heard, per observer. */
let unheard: Array<{ entries: IntersectionObserverEntry[]; tell: () => void }>;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unheard = [];
  const Native = IntersectionObserver;
  vi.stubGlobal(
    "IntersectionObserver",
    class extends Native {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        const entries: IntersectionObserverEntry[] = [];
        super((seen) => entries.push(...seen), options);
        unheard.push({
          entries,
          tell: () => {
            const seen = entries.splice(0);
            if (seen.length > 0) callback(seen, this);
          },
        });
      }
    },
  );
  await page.viewport(1000, 700);
  container = document.createElement("div");
  document.body.append(container);
  root = createRegistriesRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const SCROLLER: CSSProperties = { height: 100, overflowY: "auto" };
const SPACER: CSSProperties = { height: 400 };

const seenMost = () => Math.max(...unheard.map(({ entries }) => entries.length));
const tellAll = () => act(() => unheard.forEach(({ tell }) => tell()));

/** The part of the window beside the sidebar. */
function Pane({ left, children }: { left: number; children: ReactNode }) {
  const style = useMemo<CSSProperties>(
    () => ({ position: "fixed", left, top: 400, width: 700, paddingLeft: 200 }),
    [left],
  );
  return <div style={style}>{children}</div>;
}

it("a card closes when the sidebar slides, also when the page is busy", async () => {
  const show = (left: number) =>
    act(() =>
      root.render(
        <PortalProvider>
          <Pane left={left}>
            <HoverCard>
              <HoverCardTrigger focusable accessibilityLabel="Context window">
                <Text>25%</Text>
              </HoverCardTrigger>
              <HoverCardContent placement="top">
                <Text>32k of 128k tokens</Text>
              </HoverCardContent>
            </HoverCard>
          </Pane>
        </PortalProvider>,
      ),
    );
  show(300);
  const card = page.getByText("32k of 128k tokens");
  await userEvent.keyboard("{Tab}");
  await expect.element(card).toBeVisible();
  await expect.poll(seenMost).toBe(1);

  show(0);
  await expect.poll(seenMost).toBe(2);
  tellAll();
  await expect.element(card).not.toBeInTheDocument();
});

it("a tooltip goes with a trigger that scrolls away, also when the page is busy", async () => {
  act(() =>
    root.render(
      <div data-testid="scroller" style={SCROLLER}>
        <Tooltip>
          <TooltipTrigger accessibilityRole="button">
            <Text>Send</Text>
          </TooltipTrigger>
          <TooltipContent>
            <Text>Send message</Text>
          </TooltipContent>
        </Tooltip>
        <div style={SPACER} />
      </div>,
    ),
  );
  await userEvent.keyboard("{Tab}");
  await expect.poll(seenMost).toBe(1);
  page.getByTestId("scroller").element().scrollTop = 200;
  await expect.poll(seenMost).toBe(2);
  tellAll();
  await expect.element(page.getByRole("button", { name: "Send" })).toHaveFocus();
  // A tooltip that opens needs a moment to be measured and drawn.
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  await expect.element(page.getByRole("tooltip")).not.toBeInTheDocument();
});
