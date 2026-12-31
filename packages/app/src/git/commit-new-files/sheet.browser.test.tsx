import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import type { CommitChanges, NewFilesFolder } from "./changes";
import { askWhichNewFiles, getNewFilesQuestion } from "./question";
import { CommitNewFilesSheet } from "./sheet";

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await page.viewport(1024, 768);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <SafeAreaProvider initialMetrics={SAFE_AREA}>
          <ViewportProvider>
            <CoreRegistriesProvider>
              <PortalProvider>
                <BottomSheetModalProvider>
                  <CommitNewFilesSheet />
                  <PortalHost name="bottom-sheet" />
                </BottomSheetModalProvider>
              </PortalProvider>
            </CoreRegistriesProvider>
          </ViewportProvider>
        </SafeAreaProvider>
      </I18nextProvider>,
    ),
  );
});

afterEach(() => {
  act(() => getNewFilesQuestion()?.answer(null));
  act(() => root.unmount());
  container.remove();
});

function folder(path: string, count: number): NewFilesFolder {
  const files = Array.from({ length: count }, (_, index) => `${path ? `${path}/` : ""}${index}.ts`);
  return { path, fileCount: count, files };
}

function ask(changes: Partial<CommitChanges>): Promise<string[] | null> {
  let answer!: Promise<string[] | null>;
  act(() => {
    answer = askWhichNewFiles({
      changedFileCount: 0,
      newFolders: [],
      hostPicksFiles: true,
      newFilesNamed: true,
      ...changes,
    });
  });
  return answer;
}

function find(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="commit-new-files-${CSS.escape(id)}"]`);
}

function press(id: string) {
  act(() => find(id)!.click());
}

const commitButton = () => find("commit")!;
const tick = (id: string) => find(id)!.getAttribute("aria-checked");
const drawnFiles = () =>
  document.querySelectorAll('[data-testid^="commit-new-files-file-"]').length;

describe("CommitNewFilesSheet", () => {
  it("starts with every new file unticked and counts what goes in on the button", async () => {
    const answer = ask({ changedFileCount: 3, newFolders: [folder("src", 2)] });

    expect(tick("file-src/0.ts")).toBe("false");
    expect(tick("file-src/1.ts")).toBe("false");
    expect(tick("folder-src")).toBe("false");
    expect(find("changed")!.textContent).toBe("3 changed files go in");
    expect(commitButton().textContent).toBe("Commit 3 files");

    press("file-src/1.ts");
    expect(tick("folder-src")).toBe("mixed");
    expect(tick("all")).toBe("mixed");
    expect(commitButton().textContent).toBe("Commit 4 files");

    press("commit");
    expect(await answer).toEqual(["src/1.ts"]);
    expect(find("commit")).toBeNull();
  });

  it("cannot commit nothing", () => {
    void ask({ newFolders: [folder("src", 2)] });

    expect(commitButton().getAttribute("aria-disabled")).toBe("true");
    press("file-src/0.ts");
    expect(commitButton().getAttribute("aria-disabled")).not.toBe("true");
    expect(commitButton().textContent).toBe("Commit 1 file");
  });

  it("ticks and clears a closed folder and everything", async () => {
    const answer = ask({ newFolders: [folder("", 1), folder("lib", 60)] });

    expect(drawnFiles()).toBe(1);
    press("folder-lib");
    expect(commitButton().textContent).toBe("Commit 60 files");
    press("all");
    expect(commitButton().textContent).toBe("Commit 61 files");
    press("all");
    expect(tick("folder-lib")).toBe("false");
    press("folder-lib");
    press("commit");
    expect(await answer).toHaveLength(60);
  });

  it("draws the files of a large folder a page at a time", () => {
    void ask({ newFolders: [folder("lib", 5_000)] });

    expect(drawnFiles()).toBe(0);
    press("expand-lib");
    expect(drawnFiles()).toBe(50);
    press("more-lib");
    expect(drawnFiles()).toBe(100);
  });

  it("counts a folder the host did not list and leaves it out of Tick all", async () => {
    const answer = ask({
      newFolders: [{ path: "node_modules", fileCount: 48_000, files: [] }, folder("src", 2)],
    });

    expect(find("folder-node_modules")!.textContent).toContain("48000");
    expect(find("folder-node_modules")!.hasAttribute("aria-checked")).toBe(false);
    press("all");
    press("commit");
    expect(await answer).toEqual(["src/0.ts", "src/1.ts"]);
  });

  it("shows line breaks and text-order characters in a name", () => {
    void ask({ newFolders: [{ path: "", fileCount: 1, files: ["a\nb\u202Egpj.exe"] }] });

    expect(document.body.textContent).toContain("a\\u000ab\\u202egpj.exe");
  });

  it("answers null when it is cancelled", async () => {
    const answer = ask({ newFolders: [folder("src", 1)] });
    press("cancel");
    expect(await answer).toBeNull();
  });

  it("shows the names without ticks on a host that commits them all", async () => {
    const answer = ask({ newFolders: [folder("src", 2)], hostPicksFiles: false });

    expect(document.body.textContent).toContain("This host commits every new file");
    expect(find("file-src/0.ts")!.textContent).toBe("0.ts");
    expect(document.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
    expect(commitButton().textContent).toBe("Commit with all of them");
    press("commit");
    expect(await answer).toEqual([]);
  });
});
