import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n as testI18n } from "@/i18n/i18next";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { useDownloadStore, type Download } from "@/stores/download-store";
import type * as Router from "expo-router";
import type * as Layout from "@/constants/layout";
import { DownloadBar, DownloadStrip } from "./download-bar";

void testI18n;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof Layout>()),
  useIsCompactFormFactor: () => true,
}));

const toast = { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
const navigate = vi.hoisted(() => vi.fn());
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof Router>()),
  router: { navigate },
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  useDownloadStore.setState({ downloads: new Map(), activeDownloadId: null });
});

function showDownload(changes: Partial<Download> = {}): void {
  const download: Download = {
    id: "d1",
    serverId: "omen",
    scopeId: "omen",
    fileName: "invoice-dec.pdf",
    status: "downloading",
    startedAt: 0,
    ...changes,
  };
  act(() =>
    useDownloadStore.setState({ downloads: new Map([["d1", download]]), activeDownloadId: "d1" }),
  );
}

// A header as a screen holds it: kept but hidden (a workspace the owner left), or on screen.
function Header({
  name,
  active,
  leaveSheet,
}: {
  name: string;
  active: boolean;
  leaveSheet?: () => void;
}) {
  return (
    <RetainedPanelActivity active={active}>
      <div data-testid={name}>
        <ToastApiProvider api={toast}>
          <DownloadStrip leaveSheet={leaveSheet} />
        </ToastApiProvider>
      </div>
    </RetainedPanelActivity>
  );
}

function stripOwners(): string[] {
  return [...document.querySelectorAll('[data-testid="download-bar"]')].map(
    (strip) => strip.closest("[data-testid^='header-']")?.getAttribute("data-testid") ?? "",
  );
}

describe("the phone's download strip", () => {
  it("shows once, under the newest header on screen, however many headers are mounted", () => {
    showDownload();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const render = (pushed: boolean) =>
      act(() =>
        root?.render(
          <>
            <Header name="header-kept-workspace" active={false} />
            <Header name="header-chat" active />
            {pushed ? <Header name="header-saved-file" active /> : null}
          </>,
        ),
      );

    render(true);
    expect(stripOwners()).toEqual(["header-saved-file"]);
    expect(document.body.textContent).toContain("invoice-dec.pdf");

    // Back from the pushed screen: the chat's header holds it again.
    render(false);
    expect(stripOwners()).toEqual(["header-chat"]);
  });

  it("stays in an open sheet when the header under it mounts again, and Open closes the sheet", () => {
    showDownload();
    const closeSheet = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const render = (headerKey: string, sheet: boolean) =>
      act(() =>
        root?.render(
          <>
            <Header key={headerKey} name="header-chat" active />
            {sheet ? (
              <Header key="sheet" name="header-sheet" active leaveSheet={closeSheet} />
            ) : null}
          </>,
        ),
      );

    render("first", true);
    render("again", true);
    expect(stripOwners()).toEqual(["header-sheet"]);

    // Else the saved file opens behind the sheet.
    showDownload({
      status: "complete",
      saved: { serverId: "omen", path: "/work/invoice-dec.pdf" },
    });
    act(() => document.querySelector<HTMLElement>('[data-testid="download-note-open"]')?.click());
    expect(closeSheet).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledOnce();

    showDownload();
    render("again", false);
    expect(stripOwners()).toEqual(["header-chat"]);
  });

  it("lets the owner read that his folder could not be reached, and where the file went", () => {
    showDownload({ status: "complete", savedTo: "Downloads/Paseo", folderProblem: "silent" });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<Header name="header-chat" active />));

    const words = document.querySelector<HTMLElement>('[data-testid="download-note-text"]');
    expect(words?.textContent).toBe(
      "Saved to Downloads/Paseo. The folder you picked could not be reached.",
    );
    expect(words && getComputedStyle(words).webkitLineClamp).toBe("3");
  });

  it("lets the owner read why a download failed: up to three lines, for eight seconds", () => {
    vi.useFakeTimers();
    try {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() =>
        root?.render(
          <>
            <DownloadBar />
            <Header name="header-chat" active />
          </>,
        ),
      );
      const message = testI18n.t("downloads.notWhole");
      showDownload({ status: "error", message });

      act(() => vi.advanceTimersByTime(7000));
      const words = document.querySelector<HTMLElement>('[data-testid="download-note-text"]');
      expect(words?.textContent).toContain(message);
      expect(words && getComputedStyle(words).webkitLineClamp).toBe("3");

      act(() => vi.advanceTimersByTime(1500));
      expect(document.querySelector('[data-testid="download-note"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
