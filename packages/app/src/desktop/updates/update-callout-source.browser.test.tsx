import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type * as DesktopUpdates from "@/desktop/updates/desktop-updates";
import { useForkUpdatesStore } from "@/fork-updates/store";
import { UpdateCalloutSource } from "./update-callout-source";
import { useDesktopAppUpdater, type UseDesktopAppUpdaterReturn } from "./use-desktop-app-updater";

void testI18n;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// What a fork Mac build answers: it has no app-update.yml.
const ENOENT =
  "ENOENT: no such file or directory, open '/Applications/Paseo.app/Contents/Resources/app-update.yml'";

const desktop = vi.hoisted(() => ({
  check: vi.fn(),
  show: vi.fn(),
}));
vi.mock("@/desktop/updates/desktop-updates", async (importOriginal) => ({
  ...(await importOriginal<typeof DesktopUpdates>()),
  shouldShowDesktopUpdateSection: () => true,
  checkDesktopAppUpdate: desktop.check,
  subscribeDesktopAppUpdateDownloadProgress: async () => () => undefined,
}));
// No importOriginal: the real module and @/hooks/use-settings import each other.
vi.mock("@/desktop/settings/desktop-settings", () => ({
  DEFAULT_DESKTOP_SETTINGS: {},
  loadDesktopSettings: vi.fn(),
  migrateLegacyDesktopSettings: vi.fn(),
  useDesktopSettings: () => ({
    settings: { releaseChannel: "stable", updates: { mode: "automatic" } },
    isLoading: false,
    isSaving: false,
    error: null,
    updateSettings: vi.fn(),
  }),
}));
vi.mock("@/desktop/hooks/desktop-ipc-error", () => ({
  useDesktopIpcErrorReporter: () => () => undefined,
}));
vi.mock("@/contexts/sidebar-callout-context", () => ({
  useSidebarCallouts: () => ({ show: desktop.show }),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let updater: UseDesktopAppUpdaterReturn | null = null;

function UpdaterProbe() {
  updater = useDesktopAppUpdater();
  return null;
}

async function renderSidebar(): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <>
        <UpdateCalloutSource />
        <UpdaterProbe />
      </>,
    );
  });
}

/** The "Check for updates" button in Settings › About and the card's Retry. */
async function checkByHand(): Promise<void> {
  await act(async () => {
    await updater?.checkForUpdates();
  });
}

beforeEach(() => {
  desktop.check.mockReset().mockResolvedValue({
    hasUpdate: false,
    readyToInstall: false,
    downloading: false,
    currentVersion: null,
    latestVersion: null,
    body: null,
    date: null,
    errorMessage: ENOENT,
  });
  desktop.show.mockReset().mockReturnValue(() => undefined);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  updater = null;
});

describe("upstream's desktop updater in a fork build", () => {
  it("never checks and never shows its card", async () => {
    useForkUpdatesStore.setState({
      own: { platform: "mac", build: { id: "b1", sha: "abc", builtAt: null } },
      ownLoaded: true,
    });
    await renderSidebar();
    await checkByHand();

    // Before the fix this showed "Update failed · ENOENT … app-update.yml" in the sidebar.
    expect(updater?.isDesktopApp).toBe(false);
    expect(desktop.check).not.toHaveBeenCalled();
    expect(desktop.show).not.toHaveBeenCalled();
  });

  it("waits until the app knows which build it is", async () => {
    useForkUpdatesStore.setState({ own: null, ownLoaded: false });
    await renderSidebar();

    expect(updater?.isDesktopApp).toBe(false);
    expect(desktop.check).not.toHaveBeenCalled();
  });

  it("keeps working in a stock desktop build", async () => {
    useForkUpdatesStore.setState({ own: null, ownLoaded: true });
    await renderSidebar();

    expect(updater?.isDesktopApp).toBe(true);
    expect(desktop.check).toHaveBeenCalledWith({ releaseChannel: "stable", intent: "automatic" });

    await checkByHand();
    expect(desktop.check).toHaveBeenLastCalledWith({ releaseChannel: "stable", intent: "manual" });
    expect(desktop.show.mock.calls.map(([callout]) => callout.title)).toContain(
      testI18n.t("desktop.updates.callout.failedTitle"),
    );
  });
});
