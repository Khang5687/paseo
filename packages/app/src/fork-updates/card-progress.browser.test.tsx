import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { ForkUpdateCardProgress } from "./card-progress";
import { forkDownloadProgress } from "./model";
import { useForkUpdatesStore } from "./store";

void testI18n;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const apk = vi.hoisted(() => ({
  start: vi.fn(),
  status: vi.fn(async () => null),
  removeExcept: vi.fn(async () => 1),
}));
vi.mock("../../modules/paseo-apk-download", () => ({ apkDownloader: apk }));

const MB = 1024 * 1024;
const apkUrl =
  "https://github.com/Khang5687/paseo/releases/download/android-updates/Paseo-android-arm64-b2.apk";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function showCard(cancellable: boolean): void {
  useForkUpdatesStore.setState({
    own: { platform: "android", build: { id: "b1", sha: "old", builtAt: "2026-12-13T05:00:00Z" } },
    source: {
      serverId: "omen",
      status: {
        feed: true,
        newest: {
          id: "b2",
          sha: "new",
          builtAt: "2026-12-14T07:17:00Z",
          path: "/home/k/.paseo-fork-build/b2/Paseo-android-arm64.apk",
          bytes: 190 * MB,
          url: apkUrl,
        },
        updateAvailable: true,
        changes: [],
        builds: [],
      },
    },
    download: forkDownloadProgress({ received: 141 * MB, total: 190 * MB, cancellable }),
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<ForkUpdateCardProgress summary="Build Dec 14 · 14:17 · 2 changes" />));
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

describe("the phone's Update card while it downloads", () => {
  it("shows the MB so far and stops the download on Cancel", async () => {
    showCard(true);
    expect(byTestId("fork-update-progress-mb")?.textContent).toBe("141 of 190 MB");

    const cancel = byTestId("fork-update-cancel");
    if (!(cancel instanceof HTMLElement)) throw new Error("No Cancel");
    await act(async () => cancel.click());
    expect(apk.removeExcept).toHaveBeenCalledWith(null, apkUrl);
    expect(useForkUpdatesStore.getState().download).toEqual({ kind: "waitingTap" });
  });

  it("has no Cancel for a download over the daemon connection", () => {
    showCard(false);
    expect(byTestId("fork-update-whats-new")).not.toBe(null);
    expect(byTestId("fork-update-cancel")).toBe(null);
  });
});
