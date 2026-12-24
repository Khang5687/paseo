import { act } from "react";
import { PortalProvider } from "@gorhom/portal";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  shuffledSubarray,
} from "fast-check";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRegistriesRoot } from "@/core-actions/testing";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import { DiffDocument } from "@/git/diff-document";
import type { ChangedFile } from "@/git/diff-snapshot";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { FILE_HEADER_HEIGHT } from "./model";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const FILE: ParsedDiffFile = {
  path: "notes.txt",
  isNew: false,
  isDeleted: false,
  additions: 1,
  deletions: 0,
  status: "ok",
  hunks: [
    {
      oldStart: 1,
      oldCount: 0,
      newStart: 1,
      newCount: 1,
      lines: [
        { type: "header", content: "@@ -1,0 +1,1 @@" },
        { type: "add", content: "the line he wants to read" },
      ],
    },
  ],
};
const ANNOUNCED: ChangedFile = { ...FILE, hunks: [], isArriving: true };
const NO_FILES: ChangedFile[] = [];
const LISTED = [ANNOUNCED];
const ARRIVED = [FILE];

const INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const PREFERENCES = {
  layout: "unified" as const,
  wrapLines: false,
  codeFontSize: 12,
  monoFontFamily: "monospace",
};
const MODE = { kind: "commit" as const };
const SILENT_TOASTS: ToastApi = { show: () => () => {}, copied: () => {}, error: () => {} };

// The tests stub this to hold the surface's paints back, and still need the browser's own frames.
const browserFrame = window.requestAnimationFrame.bind(window);

let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let loadFonts: () => void;
let container: HTMLDivElement;
let root: ReturnType<typeof createRegistriesRoot>;

beforeEach(() => {
  frames = new Map();
  nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(nextFrame, callback);
    return nextFrame++;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openDiff() {
  const fonts = new Promise<FontFace[]>((resolve) => {
    loadFonts = () => resolve([]);
  });
  vi.spyOn(document.fonts, "load").mockReturnValue(fonts);
  container = document.createElement("div");
  container.style.cssText = "width: 390px; height: 400px; display: flex; flex-direction: column;";
  document.body.appendChild(container);
  root = createRegistriesRoot(container);
  await showFiles(NO_FILES);
}

async function closeDiff() {
  await act(async () => root.unmount());
  container.remove();
  frames.clear();
}

async function showFiles(files: ChangedFile[]) {
  await act(async () => {
    root.render(
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <ViewportProvider>
          <ToastApiProvider api={SILENT_TOASTS}>
            <PortalProvider>
              <DiffDocument files={files} displayPreferences={PREFERENCES} mode={MODE} />
            </PortalProvider>
          </ToastApiProvider>
        </ViewportProvider>
      </SafeAreaInsetsContext.Provider>,
    );
    await settle();
  });
}

/**
 * Lets the size, the fonts and React's own work land, without letting the surface paint. The
 * browser reports a size once per frame, after the frame's callbacks.
 */
async function settle() {
  await new Promise(browserFrame);
  await document.fonts.ready;
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function paintFrame() {
  await act(async () => {
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(performance.now());
    await settle();
  });
}

const STEPS = {
  "the list of files comes": () => showFiles(LISTED),
  "the lines come": () => showFiles(ARRIVED),
  "the font loads": () =>
    act(async () => {
      loadFonts();
      await settle();
    }),
};

function hasInkUnderTheHeader(): boolean {
  const canvas = container.querySelector<HTMLCanvasElement>('[data-testid="git-diff-canvas"]');
  const context = canvas?.getContext("2d");
  if (!canvas || !context || canvas.width === 0) return false;
  const ratio = window.devicePixelRatio || 1;
  const top = Math.ceil((FILE_HEADER_HEIGHT + 2) * ratio);
  const { data } = context.getImageData(0, top, canvas.width, Math.ceil(30 * ratio));
  for (let index = 4; index < data.length; index += 4) {
    if (data[index] !== data[0] || data[index + 1] !== data[1] || data[index + 2] !== data[2])
      return true;
  }
  return false;
}

it("rule: once a changed file is on screen with its lines loaded, the lines are drawn under its name", async () => {
  await assertProperty(
    asyncProperty(
      shuffledSubarray(["the list of files comes", "the font loads"] as const, { minLength: 1 }),
      array(constantFrom(true, false), { minLength: 3, maxLength: 3 }),
      constantFrom(0, 1, 2),
      async (before, paints, linesAt) => {
        await openDiff();
        const steps: (keyof typeof STEPS)[] = [...before];
        steps.splice(Math.min(linesAt, steps.length), 0, "the lines come");
        if (!steps.includes("the font loads")) steps.push("the font loads");
        // The host never lists a file again after its lines came.
        const lines = steps.indexOf("the lines come");
        const order = steps.filter(
          (step, index) => step !== "the list of files comes" || index < lines,
        );
        for (const [index, step] of order.entries()) {
          if (paints[index]) await paintFrame();
          await STEPS[step]();
        }
        await paintFrame();
        const drawn = hasInkUnderTheHeader();
        await closeDiff();
        expect(drawn).toBe(true);
      },
    ),
    { numRuns: 25 },
  );
});

it("draws the lines when the font loads between the file and the first paint", async () => {
  await openDiff();
  await STEPS["the lines come"]();
  await STEPS["the font loads"]();
  await paintFrame();
  expect(hasInkUnderTheHeader()).toBe(true);
  await closeDiff();
});
