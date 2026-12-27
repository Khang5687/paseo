import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { UnistylesRuntime } from "react-native-unistyles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppearanceProvider } from "@/appearance/provider";
import { RootWarmTint } from "@/appearance/warm-tint";
import { useWarmTintStore } from "@/appearance/warm-tint/store";
// The native layer, which iOS and Android resolve. The explicit extension keeps the web file from
// shadowing it.
// @ts-expect-error TS5097
import * as nativeLayer from "@/appearance/warm-tint/layer.tsx";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { APP_SETTINGS_KEY, useAppSettings, type AppSettings } from "@/hooks/use-settings";
import { DEFAULT_COMFORT_SETTINGS, type ComfortSettings } from "./settings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let reducedMotion: boolean | null = null;
let update: ((updates: Partial<AppSettings>) => Promise<void>) | null = null;

function Probe() {
  reducedMotion = useReducedMotion();
  update = useAppSettings().updateSettings;
  return null;
}

async function settle(run: () => void | Promise<void>): Promise<void> {
  await act(async () => {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function mountApp(comfort: Partial<ComfortSettings>, theme = "midnight"): Promise<void> {
  await AsyncStorage.setItem(
    APP_SETTINGS_KEY,
    JSON.stringify({ theme, comfort: { ...DEFAULT_COMFORT_SETTINGS, ...comfort } }),
  );
  update = null;
  await settle(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AppearanceProvider>
          <Probe />
        </AppearanceProvider>
        <RootWarmTint />
      </QueryClientProvider>,
    ),
  );
  // The probe mounts once the stored settings are painted.
  await vi.waitFor(async () => {
    await settle(() => undefined);
    expect(update).not.toBeNull();
  });
}

function shown() {
  return {
    theme: UnistylesRuntime.themeName,
    biggerButtons: UnistylesRuntime.getTheme().biggerButtons,
    lineRatio: UnistylesRuntime.getTheme().contentLineRatio,
    tinted: document.querySelector("[data-testid=warm-tint]") !== null,
    reducedMotion,
  };
}

const AS_TODAY = {
  theme: "darkMidnight",
  biggerButtons: false,
  lineRatio: 1.4,
  tinted: false,
  reducedMotion: false,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 22, 21, 0) });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await settle(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  await AsyncStorage.clear();
});

describe("the Comfort switch", () => {
  it("changes nothing while it is off, whatever its parts say", async () => {
    await mountApp({ enabled: false });

    expect(shown()).toEqual(AS_TODAY);
  });

  it("turns every part on at once, and off again with the chosen theme back", async () => {
    await mountApp({ enabled: true });
    expect(shown()).toEqual({
      theme: "darkNikus",
      biggerButtons: true,
      lineRatio: 1.6,
      tinted: true,
      reducedMotion: true,
    });

    await settle(() => update?.({ comfort: { ...DEFAULT_COMFORT_SETTINGS, enabled: false } }));
    expect(shown()).toEqual(AS_TODAY);
  });

  it.each([
    ["biggerButtons", { biggerButtons: true }],
    ["lineSpace", { lineRatio: 1.6 }],
    ["softerDark", { theme: "darkNikus" }],
    ["warmTint", { tinted: true }],
    ["lessMotion", { reducedMotion: true }],
  ] as const)("runs %s alone", async (part, change) => {
    await mountApp({
      enabled: true,
      biggerButtons: false,
      lineSpace: false,
      softerDark: false,
      warmTint: false,
      lessMotion: false,
      [part]: true,
    });

    expect(shown()).toEqual({ ...AS_TODAY, ...change });
  });

  it("leaves a light theme alone", async () => {
    await mountApp({ enabled: true }, "light");

    expect(shown().theme).toBe("light");
  });

  it("shows no tint in the day", async () => {
    vi.setSystemTime(new Date(2026, 11, 22, 12, 0));
    await mountApp({ enabled: true });

    expect(shown().tinted).toBe(false);
  });
});

describe("the warm tint over native modals", () => {
  const { ModalWarmTint, RootWarmTint: NativeRootWarmTint } = nativeLayer;

  function Screen({
    modals,
  }: {
    modals: { name: string; ref: { current: (() => void) | null } }[];
  }) {
    return (
      <>
        <div id="app">
          <NativeRootWarmTint />
        </div>
        {modals.map(({ name, ref }) => (
          <div key={name} id={name}>
            <ModalWarmTint shownRef={ref} />
          </div>
        ))}
      </>
    );
  }

  const tintedWindows = () =>
    [...document.querySelectorAll("[data-testid=warm-tint]")].map((tint) => tint.parentElement?.id);

  it("is drawn once, in the topmost window, and moves only when a modal is on screen", async () => {
    const sheet = { name: "sheet", ref: { current: null as (() => void) | null } };
    const menu = { name: "menu", ref: { current: null as (() => void) | null } };
    useWarmTintStore.setState({ warm: true });

    await settle(() => root.render(<Screen modals={[sheet]} />));
    expect(tintedWindows()).toEqual(["app"]);

    await settle(() => sheet.ref.current?.());
    expect(tintedWindows()).toEqual(["sheet"]);

    // Mounted above the sheet in the tree, shown after it on the screen.
    await settle(() => root.render(<Screen modals={[menu, sheet]} />));
    await settle(() => menu.ref.current?.());
    expect(tintedWindows()).toEqual(["menu"]);

    await settle(() => root.render(<Screen modals={[sheet]} />));
    expect(tintedWindows()).toEqual(["sheet"]);

    await settle(() => root.render(<Screen modals={[]} />));
    expect(tintedWindows()).toEqual(["app"]);
    useWarmTintStore.setState({ warm: false });
  });
});
