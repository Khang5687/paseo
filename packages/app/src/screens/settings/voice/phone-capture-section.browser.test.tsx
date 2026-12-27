import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { I18nextProvider } from "react-i18next";
import type { CaptureSettings } from "@getpaseo/expo-two-way-audio";
import { i18n } from "@/i18n/i18next";
import { PhoneCaptureSection } from "./phone-capture-section";

// Vite fills import.meta.env in browser tests; the app's tsconfig has no Vite client types.
const viteMeta = import.meta as { env?: Record<string, string | undefined> };
const SCREENSHOT_DIR = viteMeta.env?.VITE_PHONE_CAPTURE_SCREENSHOT_DIR;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const FRAME_STYLE = { padding: 16 };

function Harness({ saved }: { saved: Partial<CaptureSettings>[] }) {
  const [settings, setSettings] = useState<CaptureSettings>({ noiseFilter: false, callMic: true });
  const change = useCallback(
    (patch: Partial<CaptureSettings>) => {
      saved.push(patch);
      setSettings((current) => ({ ...current, ...patch }));
    },
    [saved],
  );
  return (
    <I18nextProvider i18n={i18n}>
      <div style={FRAME_STYLE}>
        <PhoneCaptureSection settings={settings} onChange={change} />
      </div>
    </I18nextProvider>
  );
}

function rowSwitch(testID: string): HTMLElement {
  const control = document.querySelector(`[data-testid="${testID}"] [role="switch"]`);
  if (!(control instanceof HTMLElement)) throw new Error(`No switch in ${testID}`);
  return control;
}

describe("PhoneCaptureSection", () => {
  it("starts with the noise filter off and the call mic on, and saves each tap", async () => {
    await page.viewport(390, 844);
    const saved: Partial<CaptureSettings>[] = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<Harness saved={saved} />));

    expect(rowSwitch("voice-phone-noise-filter").getAttribute("aria-checked")).toBe("false");
    expect(rowSwitch("voice-phone-call-mic").getAttribute("aria-checked")).toBe("true");
    if (SCREENSHOT_DIR)
      await page.screenshot({ path: `${SCREENSHOT_DIR}/phone-capture-default.png` });

    await userEvent.click(rowSwitch("voice-phone-noise-filter"));
    await userEvent.click(rowSwitch("voice-phone-call-mic"));

    expect(saved).toEqual([{ noiseFilter: true }, { callMic: false }]);
    expect(rowSwitch("voice-phone-noise-filter").getAttribute("aria-checked")).toBe("true");
    expect(rowSwitch("voice-phone-call-mic").getAttribute("aria-checked")).toBe("false");
  });
});
