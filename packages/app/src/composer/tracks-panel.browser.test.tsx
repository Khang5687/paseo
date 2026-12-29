import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  double,
  integer,
  option,
  property,
  record,
} from "fast-check";
import React, { act, useCallback, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import {
  ComposerTrackBar,
  ComposerTrackPill,
  ComposerTrackRow,
  type ComposerTrackPillSegment,
} from "./tracks";

const SUBAGENT_SEGMENTS: ComposerTrackPillSegment[] = [{ bucket: null, text: "3 subagents" }];

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

/**
 * The real menu engine, in a real browser, because both things under test only exist there: the
 * panel's dismissal runs through `selectItem`, and the running mark is a Web Animations rotation
 * that jsdom cannot report.
 */

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

function mount(node: ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<CoreRegistriesProvider>{node}</CoreRegistriesProvider>));
  mounted.push({ root, container });
  return container;
}

function unmountAll() {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
}

afterEach(unmountAll);

function click(element: Element): void {
  act(() => {
    (element as HTMLElement).click();
  });
}

function pill(): HTMLElement {
  const trigger = document.querySelector('[data-testid="pill"]');
  if (!(trigger instanceof HTMLElement)) {
    throw new Error("track pill did not render");
  }
  return trigger;
}

function openPanel(): void {
  click(pill());
}

function row(testID: string): Element | null {
  return document.querySelector(`[data-testid="${testID}"]`);
}

function isPanelOpen(): boolean {
  return pill().getAttribute("aria-expanded") === "true";
}

describe("composer track panel", () => {
  it("dismisses itself when a row is chosen", () => {
    const onPress = vi.fn();
    mount(
      <ComposerTrackPill testID="pill" segments={SUBAGENT_SEGMENTS} panelTitle="Subagents">
        <ComposerTrackRow accessibilityLabel="Subagent one" testID="row" onPress={onPress}>
          <Text>Subagent one</Text>
        </ComposerTrackRow>
      </ComposerTrackPill>,
    );

    openPanel();
    const target = row("row");
    expect(target).not.toBeNull();

    click(target as Element);

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(isPanelOpen()).toBe(false);
    expect(row("row")).toBeNull();
  });

  it("stays open for a row whose result lands in the panel", () => {
    const onPress = vi.fn();
    mount(
      <ComposerTrackPill testID="pill" segments={SUBAGENT_SEGMENTS} panelTitle="Subagents">
        <ComposerTrackRow
          accessibilityLabel="Archive finished"
          testID="row"
          closeOnSelect={false}
          onPress={onPress}
        >
          <Text>Archive finished</Text>
        </ComposerTrackRow>
      </ComposerTrackPill>,
    );

    openPanel();
    click(row("row") as Element);

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(isPanelOpen()).toBe(true);
    expect(row("row")).not.toBeNull();
  });

  it("closes for good when the panel it belongs to leaves the screen", () => {
    const onPress = vi.fn();
    function Harness() {
      const [active, setActive] = useState(true);
      const hide = useCallback(() => setActive(false), []);
      const show = useCallback(() => setActive(true), []);
      return (
        <>
          <Pressable accessibilityRole="button" testID="hide" onPress={hide} />
          <Pressable accessibilityRole="button" testID="show" onPress={show} />
          <RetainedPanelActivity active={active}>
            <ComposerTrackPill testID="pill" segments={SUBAGENT_SEGMENTS} panelTitle="Subagents">
              <ComposerTrackRow
                accessibilityLabel="Subagent one"
                testID="row"
                closeOnSelect={false}
                onPress={onPress}
              >
                <Text>Subagent one</Text>
              </ComposerTrackRow>
            </ComposerTrackPill>
          </RetainedPanelActivity>
        </>
      );
    }
    mount(<Harness />);

    openPanel();
    expect(isPanelOpen()).toBe(true);

    click(row("hide") as Element);
    click(row("show") as Element);

    expect(isPanelOpen()).toBe(false);
    expect(row("row")).toBeNull();
  });

  it("leaves the panel alone when a row's own action button is pressed", () => {
    const onPress = vi.fn();
    const onAction = vi.fn();
    mount(
      <ComposerTrackPill testID="pill" segments={SUBAGENT_SEGMENTS} panelTitle="Subagents">
        <ComposerTrackRow accessibilityLabel="Subagent one" testID="row" onPress={onPress}>
          <Text>Subagent one</Text>
          <Pressable accessibilityRole="button" testID="row-archive" onPress={onAction}>
            <Text>Archive</Text>
          </Pressable>
        </ComposerTrackRow>
      </ComposerTrackPill>,
    );

    openPanel();
    expect(document.querySelector("button button")).toBeNull();
    expect(row("row")?.getAttribute("role")).toBe("menuitem");
    click(row("row-archive") as Element);

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
    expect(isPanelOpen()).toBe(true);
  });

  it.each(["Enter", " "])("selects a track row with %j", (key) => {
    const select = vi.fn();
    mount(
      <ComposerTrackPill testID="pill" segments={SUBAGENT_SEGMENTS} panelTitle="Subagents">
        <ComposerTrackRow accessibilityLabel="Subagent one" testID="row" onPress={select}>
          <Text>Subagent one</Text>
        </ComposerTrackRow>
      </ComposerTrackPill>,
    );
    openPanel();
    const target = row("row") as HTMLElement;
    act(() => {
      target.focus();
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
    });
    expect(select).toHaveBeenCalledTimes(1);
    expect(isPanelOpen()).toBe(false);
  });

  it("titles the popover with the panel title and the pill's own text", () => {
    mount(
      <ComposerTrackPill
        testID="pill"
        segments={[
          { bucket: "running", text: "1 working" },
          { bucket: "failed", text: "2 failed" },
        ]}
        panelTitle="Subagents"
      >
        <ComposerTrackRow accessibilityLabel="Subagent one" testID="row">
          <Text>Subagent one</Text>
        </ComposerTrackRow>
      </ComposerTrackPill>,
    );

    expect(row("pill-panel-title")).toBeNull();
    openPanel();

    expect(row("pill-panel-title")?.textContent).toBe("Subagents · 1 working · 2 failed");
  });

  it("closes an open panel on targetKey switch while keeping the pill trigger mounted", () => {
    function SwitchablePill() {
      const [targetKey, setTargetKey] = useState("srv:ws:agent-1");
      const switchTarget = useCallback(() => setTargetKey("srv:ws:agent-2"), []);
      return (
        <>
          <Pressable accessibilityRole="button" testID="switch-target" onPress={switchTarget} />
          <ComposerTrackPill
            targetKey={targetKey}
            testID="pill"
            segments={SUBAGENT_SEGMENTS}
            panelTitle="Subagents"
          >
            <ComposerTrackRow
              accessibilityLabel="Row"
              testID="row"
              closeOnSelect={false}
              onPress={vi.fn()}
            >
              <Text>{targetKey}</Text>
            </ComposerTrackRow>
          </ComposerTrackPill>
        </>
      );
    }

    mount(<SwitchablePill />);
    const initialTrigger = pill();
    openPanel();
    expect(isPanelOpen()).toBe(true);
    expect(row("row")).not.toBeNull();

    click(row("switch-target") as Element);

    expect(isPanelOpen()).toBe(false);
    expect(row("row")).toBeNull();
    expect(pill()).toBe(initialTrigger);
  });
});

const BAR_PILL_STYLE = { width: 120, height: 32 };
const TRANSCRIPT_STYLE = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
const NARROW_HOST = { position: "relative", width: 300, height: 120 } as const;
const WIDE_HOST = { position: "relative", width: 400, height: 120 } as const;

function mountTrackBar({
  host,
  pills,
}: {
  host: typeof NARROW_HOST | typeof WIDE_HOST;
  pills: number;
}): void {
  mount(
    <MobilePanelsProvider>
      <View style={host}>
        <View testID="transcript" style={TRANSCRIPT_STYLE} />
        <ComposerTrackBar>
          {Array.from({ length: pills }, (_, index) => (
            <View key={index} testID={`bar-pill-${index}`} style={BAR_PILL_STYLE} />
          ))}
        </ComposerTrackBar>
      </View>
    </MobilePanelsProvider>,
  );
}

function byTestID(testID: string): HTMLElement {
  const element = document.querySelector(`[data-testid="${testID}"]`);
  if (!(element instanceof HTMLElement)) {
    throw new Error(`${testID} did not render`);
  }
  return element;
}

/** The element that receives a touch landing at this point of the page. */
function hitTest(x: number, y: number): Element | null {
  return document.elementFromPoint(x, y);
}

const NEXT_SEGMENTS: ComposerTrackPillSegment[] = [{ bucket: "running", text: "1 working" }];

/** Two pills over a message box as wide as `style` says, on a phone or not. */
function twoPills(first: ComposerTrackPillSegment, isPhone: boolean, style: ViewStyle) {
  const segments = [first];
  return (
    <CompactViewportContext value={isPhone}>
      <MobilePanelsProvider>
        <View style={style}>
          <ComposerTrackBar>
            <ComposerTrackPill testID="pill" segments={segments} panelTitle="First">
              <Text>{first.text}</Text>
            </ComposerTrackPill>
            <ComposerTrackPill testID="next" segments={NEXT_SEGMENTS} panelTitle="Next">
              <Text>1 working</Text>
            </ComposerTrackPill>
          </ComposerTrackBar>
        </View>
      </MobilePanelsProvider>
    </CompactViewportContext>
  );
}

/** How wide and high the parts of the first pill are, without its label. */
function sizesBesideLabel() {
  return [...byTestID("pill-segment-0").children]
    .filter((_, index) => index !== 1)
    .map((part) => {
      const { width, height } = part.getBoundingClientRect();
      return { width: Math.round(width), height: Math.round(height) };
    });
}

const pillWords = array(constantFrom("on hold", "Fork build 412", "đang chờ", "y".repeat(40)), {
  minLength: 1,
  maxLength: 12,
}).map((words) => words.join(" "));

it("rule: a long label never pushes the next pill out of view, and its own mark and bar stay whole", () => {
  assertProperty(
    property(
      integer({ min: 320, max: 1280 }),
      pillWords,
      record({
        bucket: constantFrom("done", "failed", "running", "needs_input"),
        progress: option(
          record({ fraction: double({ min: 0, max: 1, noNaN: true }), striped: boolean() }),
          { nil: undefined },
        ),
        suffix: option(constantFrom("+2 more"), { nil: undefined }),
      }),
      (width, text, { bucket, progress, suffix }) => {
        unmountAll();
        const chat = { position: "relative", width, height: 120 } as const;
        mount(twoPills({ bucket, text: "a", suffix, progress }, width < 600, chat));
        const whole = sizesBesideLabel();
        unmountAll();
        mount(twoPills({ bucket, text, suffix, progress }, width < 600, chat));
        const line = byTestID("composer-track-scroll").getBoundingClientRect();
        const shown = byTestID("pill").getBoundingClientRect();
        // At least the mark of the next pill and its first letters.
        expect(byTestID("next").getBoundingClientRect().left).toBeLessThan(line.right - 44);
        const parts = [...byTestID("pill-segment-0").children];
        expect(parts).toHaveLength(2 + (suffix ? 1 : 0) + (progress ? 1 : 0));
        expect(sizesBesideLabel()).toEqual(whole);
        for (const part of parts) {
          const { left, right, width: partWidth } = part.getBoundingClientRect();
          expect(partWidth).toBeGreaterThan(0);
          expect(left).toBeGreaterThanOrEqual(shown.left);
          expect(right).toBeLessThanOrEqual(shown.right);
        }
      },
    ),
    { numRuns: 30 },
  );
});

describe("composer track bar", () => {
  // Android's horizontal ScrollView ignores the drag unless the scroller itself can be touched.
  // Browsers scroll either way, so this is the only part of that bug a browser can see.
  it("keeps the scroller touchable, so Android can drag the row", () => {
    mountTrackBar({ host: NARROW_HOST, pills: 4 });

    expect(getComputedStyle(byTestID("composer-track-scroll")).pointerEvents).toBe("auto");
  });

  it("leaves the empty part of the row to the transcript", () => {
    mountTrackBar({ host: WIDE_HOST, pills: 1 });

    const pillRect = byTestID("bar-pill-0").getBoundingClientRect();
    const transcript = byTestID("transcript");
    const emptyX = transcript.getBoundingClientRect().right - 40;
    expect(emptyX).toBeGreaterThan(pillRect.right);

    expect(hitTest(emptyX, pillRect.top + pillRect.height / 2)).toBe(transcript);
  });

  it("caps a pill with a long label, so the next pill stays in view", () => {
    const reason =
      "on hold while you work through the account list yourself. The list is in the shared drive under accounts, sorted by region and then by the date each account was opened.";
    mount(
      <MobilePanelsProvider>
        <View style={WIDE_HOST}>
          <View testID="transcript" style={TRANSCRIPT_STYLE} />
          <ComposerTrackBar>
            <ComposerTrackPill
              testID="pill"
              segments={[{ bucket: "done", text: `5 on hold · ${reason}` }]}
              panelTitle="On hold"
            >
              <Text testID="full-reason">{reason}</Text>
            </ComposerTrackPill>
            <View testID="bar-pill-next" style={BAR_PILL_STYLE} />
          </ComposerTrackBar>
        </View>
      </MobilePanelsProvider>,
    );

    const pillRect = pill().getBoundingClientRect();
    expect(pillRect.width).toBeLessThanOrEqual(320);
    const labelText = Array.from(byTestID("pill-segment-0").querySelectorAll("*")).find(
      (element) => element.textContent?.startsWith("5 on hold") && element.children.length === 0,
    );
    if (!(labelText instanceof HTMLElement)) throw new Error("pill label did not render");
    expect(getComputedStyle(labelText).textOverflow).toBe("ellipsis");
    expect(labelText.scrollWidth).toBeGreaterThan(labelText.clientWidth);

    const next = byTestID("bar-pill-next").getBoundingClientRect();
    expect(next.left).toBeLessThan(byTestID("composer-track-scroll").getBoundingClientRect().right);

    openPanel();
    expect(isPanelOpen()).toBe(true);
    expect(row("full-reason")?.textContent).toBe(reason);
  });

  it("takes touches where the row fades out", () => {
    mountTrackBar({ host: NARROW_HOST, pills: 4 });

    const track = byTestID("composer-track-scroll");
    const { right, top, height } = track.getBoundingClientRect();
    expect(track.contains(hitTest(right - 12, top + height / 2))).toBe(true);
  });
});

describe("composer track pill status mark", () => {
  it("draws every state it is given, so a running child survives a failed sibling", () => {
    const container = mount(
      <ComposerTrackPill
        testID="pill"
        segments={[
          { bucket: "failed", text: "1 failed" },
          { bucket: "running", text: "1 working" },
        ]}
        panelTitle="Subagents"
      >
        <Text>rows</Text>
      </ComposerTrackPill>,
    );

    const segments = [...container.querySelectorAll('[data-testid^="pill-segment-"]')];
    expect(segments.map((segment) => segment.textContent)).toEqual(["1 failed", "1 working"]);
  });
});
