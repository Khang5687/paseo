import path from "node:path";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs the real Unistyles web runtime in Chromium and moves the OS color scheme with
// `emulateMedia`. The app test aliases replace Unistyles, so the probe bundles around them.
async function bundleProbe(): Promise<string> {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { StyleSheet, UnistylesRuntime } from 'react-native-unistyles';
        StyleSheet.configure({
          themes: {
            light: { colors: { surface0: '#ffffff' } },
            dark: { colors: { surface0: '#181b1a' } },
            zinc: { colors: { surface0: '#27272a' } },
          },
          settings: { adaptiveThemes: true },
        });
        const surface0 = () =>
          getComputedStyle(document.documentElement).getPropertyValue('--colors-surface0').trim();
        window.probe = {
          useManualTheme: (name) => {
            UnistylesRuntime.setAdaptiveThemes(false);
            UnistylesRuntime.setTheme(name);
          },
          useSystemTheme: () => UnistylesRuntime.setAdaptiveThemes(true),
          sizeReads: () => {
            const width = window.innerWidth;
            let reads = 0;
            Object.defineProperty(window, 'innerWidth', {
              configurable: true,
              get: () => { reads += 1; return width; },
            });
            StyleSheet.create((theme) => ({ box: { color: theme.colors.surface0 } }));
            const withoutSize = reads;
            let seenWidth = 0;
            StyleSheet.create((theme, rt) => {
              seenWidth = rt.screen.width;
              return { box: { width: rt.screen.width } };
            });
            delete window.innerWidth;
            return { withoutSize, sawWindowWidth: seenWidth === width };
          },
          useSystemThemeWithDarkSide: (surface0) => {
            UnistylesRuntime.updateTheme('dark', () => ({ colors: { surface0 } }));
            UnistylesRuntime.setAdaptiveThemes(true);
          },
          read: () => ({
            themeName: UnistylesRuntime.themeName,
            rootClass: document.documentElement.className,
            surface0: surface0(),
          }),
        };
      `,
      resolveDir: path.resolve(import.meta.dirname, "../.."),
      loader: "js",
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    write: false,
    mainFields: ["browser", "module", "main"],
    conditions: ["browser"],
    resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".js", ".json"],
    alias: { "react-native": "react-native-web" },
    define: { __DEV__: "true", "process.env.NODE_ENV": '"development"' },
  });
  return outputFiles[0].text;
}

interface ThemeState {
  themeName: string;
  rootClass: string;
  surface0: string;
}

describe("Unistyles web runtime follows the OS color scheme after switching back to System", () => {
  let browser: Browser;
  let page: Page;
  let script: string;

  beforeAll(async () => {
    script = await bundleProbe();
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function openApp(colorScheme: "light" | "dark"): Promise<void> {
    page = await browser.newPage({ colorScheme });
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ content: script });
  }

  const read = (): Promise<ThemeState> =>
    page.evaluate(() => (window as unknown as { probe: { read(): ThemeState } }).probe.read());
  const call = (
    method: "useManualTheme" | "useSystemTheme" | "useSystemThemeWithDarkSide",
    arg?: string,
  ) =>
    page.evaluate(
      ([name, value]) =>
        (window as unknown as { probe: Record<string, (v?: string) => void> }).probe[name!](value),
      [method, arg] as const,
    );

  it.each([
    { manual: "light", from: "dark", to: "light", expectedSurface: "#ffffff" },
    { manual: "zinc", from: "dark", to: "light", expectedSurface: "#ffffff" },
    { manual: "dark", from: "light", to: "dark", expectedSurface: "#181b1a" },
  ] as const)(
    "System after $manual theme follows the OS going $from to $to",
    async ({ manual, from, to, expectedSurface }) => {
      await openApp(from);
      await call("useManualTheme", manual);
      await call("useSystemTheme");

      await page.emulateMedia({ colorScheme: to });

      const state = await read();
      expect(state).toEqual({ themeName: to, rootClass: "", surface0: expectedSurface });
      await page.close();
    },
  );

  // Reading the window's size makes the browser lay out the whole page again after any change.
  it("reads the window's size only for a stylesheet that uses it", async () => {
    await openApp("dark");
    const result = await page.evaluate(() =>
      (window as unknown as { probe: { sizeReads(): { withoutSize: number } } }).probe.sizeReads(),
    );

    expect(result).toEqual({ withoutSize: 0, sawWindowWidth: true });
    await page.close();
  });
  it("follows the OS from a cold start in System", async () => {
    await openApp("dark");
    await page.emulateMedia({ colorScheme: "light" });

    expect(await read()).toEqual({ themeName: "light", rootClass: "", surface0: "#ffffff" });
    await page.close();
  });

  it("keeps a manual theme fixed when the OS changes, then follows the OS again in System", async () => {
    await openApp("dark");
    await call("useManualTheme", "zinc");
    await page.emulateMedia({ colorScheme: "light" });
    expect(await read()).toMatchObject({ themeName: "zinc", surface0: "#27272a" });

    await call("useSystemTheme");
    expect(await read()).toEqual({ themeName: "light", rootClass: "", surface0: "#ffffff" });

    await page.emulateMedia({ colorScheme: "dark" });
    expect(await read()).toEqual({ themeName: "dark", rootClass: "", surface0: "#181b1a" });
    await page.close();
  });

  it.each(["dark", "light"] as const)(
    "shows a repainted dark side only while the OS is dark, starting from %s",
    async (from) => {
      await openApp(from);
      await call("useSystemThemeWithDarkSide", "#000000");

      await page.emulateMedia({ colorScheme: "dark" });
      expect(await read()).toEqual({ themeName: "dark", rootClass: "", surface0: "#000000" });

      await page.emulateMedia({ colorScheme: "light" });
      expect(await read()).toEqual({ themeName: "light", rootClass: "", surface0: "#ffffff" });

      await call("useManualTheme", "zinc");
      await call("useSystemThemeWithDarkSide", "#181b1a");
      await page.emulateMedia({ colorScheme: "dark" });
      expect(await read()).toEqual({ themeName: "dark", rootClass: "", surface0: "#181b1a" });
      await page.close();
    },
  );
});
