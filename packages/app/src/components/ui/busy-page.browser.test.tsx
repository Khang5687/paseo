import { PortalProvider } from "@gorhom/portal";
import React, { act, useMemo, type CSSProperties, type ReactNode } from "react";
import { Text } from "react-native";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createRegistriesRoot } from "@/core-actions/testing";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

/**
 * On a busy page the browser has seen a trigger in several places before the app hears of the first.
 * It then hands over all of them in one call, the oldest first. This observer does that when told.
 */
class BusyObserver implements IntersectionObserver {
  static all = new Set<BusyObserver>();
  static look = () => BusyObserver.all.forEach((observer) => observer.look());
  static tell = () => act(() => BusyObserver.all.forEach((observer) => observer.tell()));

  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];
  private target: Element | null = null;
  private seen: IntersectionObserverEntry[] = [];

  constructor(private readonly callback: IntersectionObserverCallback) {}

  observe(target: Element) {
    this.target = target;
    BusyObserver.all.add(this);
  }

  disconnect() {
    BusyObserver.all.delete(this);
  }

  unobserve() {
    this.disconnect();
  }

  takeRecords() {
    return this.seen.splice(0);
  }

  private look() {
    const target = this.target!;
    const boundingClientRect = target.getBoundingClientRect();
    const pane = target.closest("[data-testid=pane]")!.getBoundingClientRect();
    const isIntersecting =
      boundingClientRect.bottom > pane.top && boundingClientRect.top < pane.bottom;
    this.seen.push({
      target,
      boundingClientRect,
      isIntersecting,
      intersectionRatio: isIntersecting ? 1 : 0,
      intersectionRect: boundingClientRect,
      rootBounds: null,
      time: performance.now(),
    });
  }

  private tell() {
    this.callback(this.takeRecords(), this);
  }
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", BusyObserver);
  container = document.createElement("div");
  document.body.append(container);
  root = createRegistriesRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const SPACER: CSSProperties = { height: 400 };

/** The part of the window beside the sidebar. */
function Pane({ left, children }: { left: number; children: ReactNode }) {
  const style = useMemo<CSSProperties>(
    () => ({
      position: "fixed",
      left,
      top: 300,
      width: 700,
      height: 100,
      paddingLeft: 200,
      overflowY: "auto",
    }),
    [left],
  );
  return (
    <div data-testid="pane" style={style}>
      {children}
    </div>
  );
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

  BusyObserver.look();
  show(0);
  BusyObserver.look();
  await expect.element(card).toBeVisible();
  BusyObserver.tell();
  await expect.element(card).not.toBeInTheDocument();
});

it("a tooltip goes with a trigger that scrolls away, also when the page is busy", async () => {
  act(() =>
    root.render(
      <Pane left={0}>
        <Tooltip>
          <TooltipTrigger accessibilityRole="button">
            <Text>Send</Text>
          </TooltipTrigger>
          <TooltipContent>
            <Text>Send message</Text>
          </TooltipContent>
        </Tooltip>
        <div style={SPACER} />
      </Pane>,
    ),
  );
  const tooltip = page.getByRole("tooltip");
  await userEvent.keyboard("{Tab}");
  await expect.poll(() => BusyObserver.all.size).toBe(1);
  BusyObserver.look();
  BusyObserver.tell();
  await expect.element(tooltip).toBeVisible();

  const pane = page.getByTestId("pane").element();
  pane.scrollTop = 200;
  BusyObserver.look();
  BusyObserver.tell();
  await expect.element(tooltip).not.toBeInTheDocument();

  BusyObserver.look();
  pane.scrollTop = 0;
  BusyObserver.look();
  BusyObserver.tell();
  await expect.element(tooltip).toBeVisible();
});
