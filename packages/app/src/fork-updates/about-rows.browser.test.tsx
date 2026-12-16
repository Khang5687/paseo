import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { ForkUpdateAboutRows } from "./about-rows";
import type * as UseSettings from "@/hooks/use-settings";
import { useForkUpdatesStore } from "./store";

void testI18n;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const settings = vi.hoisted(() => ({ forkUpdatesAutoDownload: false }));
vi.mock("@/hooks/use-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof UseSettings>()),
  useAppSettings: () => ({ settings, isLoading: false, updateSettings: vi.fn() }),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function autoDownloadHint(platform: "android" | "mac", on: boolean): string {
  settings.forkUpdatesAutoDownload = on;
  useForkUpdatesStore.setState({
    own: { platform, build: { id: "b1", sha: "old", builtAt: "2026-12-13T05:00:00Z" } },
    source: null,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<ForkUpdateAboutRows />));
  const row = document.querySelector('[data-testid="fork-about-auto-download"]');
  if (!(row instanceof HTMLElement)) throw new Error("No auto-download row");
  const text = row.textContent ?? "";
  act(() => root?.unmount());
  container.remove();
  root = null;
  container = null;
  return text;
}

describe("the Download updates automatically hint in Settings › About", () => {
  it("says what the switch does in the position it is in", () => {
    // Before the fix the phone row said "Off: …" with the switch on.
    expect(autoDownloadHint("android", true)).toContain("On: the update downloads by itself");
    expect(autoDownloadHint("android", false)).toContain("Off: the update waits");
    expect(autoDownloadHint("mac", true)).toContain("On: the update downloads in the background");
    expect(autoDownloadHint("mac", false)).toContain("Off: the update downloads when you tap");
  });
});
