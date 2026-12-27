import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  record,
} from "fast-check";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { LANGUAGE_OPTIONS } from "@/i18n/locales";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import type { VoiceListenView } from "@/voice/voice-runtime";
import { RealtimeVoiceOverlay } from "./realtime-voice-overlay";

// Load translations so the buttons carry their real accessible names.
void i18n;

const voice = vi.hoisted(() => ({
  listenState: null as VoiceListenView | null,
  liveText: "",
  waitingForOver: false,
}));

vi.mock("@/contexts/voice-context", () => ({
  useVoice: () => ({
    listenState: voice.listenState,
    liveText: voice.liveText,
    waitingForOver: voice.waitingForOver,
    phase: "listening",
    wake: () => {},
  }),
  useVoiceTelemetry: () => ({ volume: 0.6, isSpeaking: true, segmentDuration: 0 }),
}));

// The web build has no microphone picker; the phone does, and it takes a slot in the row.
vi.mock("@/voice/use-microphone-routes", () => ({
  useMicrophoneRoutes: () => ({
    state: {
      routes: [{ key: "bt", kind: "bluetooth", name: "Buds" }],
      preferredKey: "bt",
      preferredName: "Buds",
      activeKey: "bt",
    },
    choose: () => true,
  }),
}));

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

const TOAST: ToastApi = { show: () => () => {}, copied: () => {}, error: () => {} };
// The composer's own Stop disc, touch-sized as on a phone.
const AGENT_STOP = (
  <View
    testID="agent-stop"
    style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "red" }}
  />
);
const NOOP = () => {};
// Composer padding on each side of the bar.
const COMPOSER_PADDING = 16;
// Android scales text with the font setting and leaves dp alone; zoom on text does the same here.
const largeTextCss = (fontScale: number) => `[dir="auto"] { zoom: ${fontScale}; }`;
const LONG_TALK =
  "Okay so what I want you to do next is go through every open pull request and tell me which ones";

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let largeText: HTMLStyleElement | null = null;

function unmountBar() {
  if (root) act(() => root?.unmount());
  container?.remove();
  largeText?.remove();
  root = null;
  container = null;
  largeText = null;
  voice.listenState = null;
  voice.liveText = "";
  voice.waitingForOver = false;
}

afterEach(async () => {
  unmountBar();
  await i18n.changeLanguage("en");
});

async function mountBar(
  screenWidth: number,
  fontScale: number,
  isMuted = false,
): Promise<HTMLElement> {
  await page.viewport(screenWidth, 844);
  if (fontScale !== 1) {
    largeText = document.createElement("style");
    largeText.textContent = largeTextCss(fontScale);
    document.head.appendChild(largeText);
  }
  const host = document.createElement("div");
  host.style.width = `${screenWidth - COMPOSER_PADDING * 2}px`;
  document.body.appendChild(host);
  container = host;
  const mounted = createRoot(host);
  root = mounted;
  act(() =>
    mounted.render(
      <ToastApiProvider api={TOAST}>
        <PortalProvider>
          <CompactViewportContext.Provider value>
            <RealtimeVoiceOverlay
              agentStop={AGENT_STOP}
              isMuted={isMuted}
              isSwitching={false}
              onToggleMute={NOOP}
              onStop={NOOP}
            />
          </CompactViewportContext.Provider>
        </PortalProvider>
      </ToastApiProvider>,
    ),
  );
  const bar = host.firstElementChild;
  if (!(bar instanceof HTMLElement)) throw new Error("voice bar did not render");
  return bar;
}

function rectOf(bar: HTMLElement, selector: string): DOMRect {
  const element = bar.querySelector(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element.getBoundingClientRect();
}

function inside(inner: DOMRect, outer: DOMRect): boolean {
  return (
    inner.left >= outer.left - 0.5 &&
    inner.right <= outer.right + 0.5 &&
    inner.top >= outer.top - 0.5 &&
    inner.bottom <= outer.bottom + 0.5
  );
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5
  );
}

const BUTTONS = {
  microphone: '[data-testid="realtime-voice-microphone"]',
  black: '[data-testid="realtime-voice-black"]',
  endVoice: '[data-testid="realtime-voice-end"]',
  agentStop: '[data-testid="agent-stop"]',
};

function expectFits(bar: HTMLElement, muteLabel = "Mute realtime voice"): void {
  const barRect = bar.getBoundingClientRect();
  const all = { ...BUTTONS, mute: `[aria-label="${muteLabel}"]` };
  const buttons = Object.entries(all).map(([name, selector]) => ({
    name,
    rect: rectOf(bar, selector),
  }));
  for (const { name, rect } of buttons) {
    expect({ name, inside: inside(rect, barRect) }).toEqual({ name, inside: true });
    expect({ name, width: rect.width, height: rect.height }).toEqual({
      name,
      width: 44,
      height: 44,
    });
  }
  const meterRow = rectOf(bar, '[data-testid="realtime-voice-listen-state"]');
  expect(inside(meterRow, barRect)).toBe(true);
  for (const [index, { name, rect }] of buttons.entries()) {
    expect({ name, overMeterRow: overlaps(rect, meterRow) }).toEqual({ name, overMeterRow: false });
    for (const other of buttons.slice(index + 1)) {
      expect({ pair: `${name}/${other.name}`, overlap: overlaps(rect, other.rect) }).toEqual({
        pair: `${name}/${other.name}`,
        overlap: false,
      });
    }
  }
}

const LANGUAGES = LANGUAGE_OPTIONS.map(({ value }) => value).filter((value) => value !== "system");

it("rule: every button of the voice bar is whole and free, on any phone, text size and language", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 320, max: 430 }),
      constantFrom(1, 1.15, 1.3),
      constantFrom(...LANGUAGES),
      record({
        isMuted: boolean(),
        isAsleep: boolean(),
        waitsForOver: boolean(),
        isTalking: boolean(),
      }),
      async (screenWidth, fontScale, language, now) => {
        unmountBar();
        await i18n.changeLanguage(language);
        voice.liveText = now.isTalking ? LONG_TALK : "";
        voice.waitingForOver = now.waitsForOver;
        voice.listenState = now.isAsleep
          ? { state: "waiting_for_wake", mode: "wake", endsAt: null }
          : { state: "listening", mode: "always", endsAt: null };
        const bar = await mountBar(screenWidth, fontScale, now.isMuted);
        expectFits(bar, i18n.t(`realtimeVoice.actions.${now.isMuted ? "unmute" : "mute"}`));
      },
    ),
    { numRuns: 40 },
  );
});

describe("voice bar at phone width", () => {
  for (const screenWidth of [360, 390, 412]) {
    for (const fontScale of [1, 1.3]) {
      it(`keeps every button and the live text inside the bar at ${screenWidth} px, text x${fontScale}`, async () => {
        voice.liveText = LONG_TALK;
        const bar = await mountBar(screenWidth, fontScale);
        expectFits(bar);
        expect(
          inside(
            rectOf(bar, '[data-testid="realtime-voice-live-text"]'),
            bar.getBoundingClientRect(),
          ),
        ).toBe(true);
      });
    }
  }

  it("says how to send while words wait for 'over', with every button still in reach", async () => {
    voice.waitingForOver = true;
    voice.listenState = { state: "listening", mode: "always", endsAt: null };
    const bar = await mountBar(360, 1.3);
    expectFits(bar);
    const hint = rectOf(bar, '[data-testid="realtime-voice-say-over"]');
    expect(inside(hint, bar.getBoundingClientRect())).toBe(true);
    expect(bar.textContent).toContain("Say 'over' to send");
  });

  it("shows the live words instead of the 'over' hint while he talks", async () => {
    voice.waitingForOver = true;
    voice.liveText = LONG_TALK;
    const bar = await mountBar(390, 1);
    expect(bar.querySelector('[data-testid="realtime-voice-say-over"]')).toBeNull();
    expect(bar.querySelector('[data-testid="realtime-voice-live-text"]')).not.toBeNull();
  });

  it("shows the sleeping state in the meter row with every button still in reach", async () => {
    voice.listenState = { state: "waiting_for_wake", mode: "wake", endsAt: null };
    const bar = await mountBar(360, 1.3);
    expectFits(bar);
    expect(bar.textContent).toContain("Tap to wake");
  });

  it("gives Black an accessible name but no visible word", async () => {
    const bar = await mountBar(390, 1);
    const black = bar.querySelector(BUTTONS.black);
    expect(black?.getAttribute("aria-label")).toBe(
      "Turn the screen black while voice keeps running",
    );
    expect(black?.textContent).toBe("");
  });
});
