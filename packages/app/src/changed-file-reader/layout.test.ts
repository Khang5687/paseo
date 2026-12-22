import { describe, expect, it } from "vitest";
import { solveShellLayout } from "@/shell-layout/solver";
import type { ShellIntent, ViewportSnapshot } from "@/shell-layout/types";
import { ZERO_SAFE_AREA_INSETS } from "@/shell-layout/viewport-model";
import { canReadChangedFileBeside, resolveChangedFileShellIntent } from "./layout";

const RAIL = 52;
const MIN_CHAT = 360;

const VIEWPORT: ViewportSnapshot = {
  width: 1180,
  height: 820,
  safeArea: ZERO_SAFE_AREA_INSETS,
  topBand: null,
  divisions: [],
  verticalBarEdge: "none",
  verticalBar: null,
  occlusions: [],
  fontScale: 1,
};

const INTENT: ShellIntent = {
  chromeEnabled: true,
  focusMode: false,
  leadingWantedDocked: false,
  leadingPreferredWidth: 320,
  trailingWantedOpen: false,
  trailingPreferredWidth: 320,
  trailingMinWidth: 240,
  centerMinWidth: 0,
  activeOverlay: "none",
  floatingHeaderEligible: false,
  hasTopLeftWindowControls: false,
  leadingUsageItemShown: false,
  touchPrimaryPointer: true,
  consumesWideTopInset: false,
};

/** The widths on screen while a file is open, with the rail taken back out of the file's region. */
function readingWidths(input: { width: number; listOpen?: boolean; listWidth?: number }) {
  const railShown = !input.listOpen;
  const layout = solveShellLayout(
    { ...VIEWPORT, width: input.width },
    {
      ...INTENT,
      leadingWantedDocked: input.listOpen === true,
      ...resolveChangedFileShellIntent({
        usableWidth: input.width,
        railShown,
        leadingPreferredWidth: input.listWidth ?? 320,
      }),
    },
  );
  return {
    list: layout.leading.placement === "dock" ? layout.leading.width : 0,
    chat: layout.center.width,
    file: layout.trailing.placement === "dock" ? layout.trailing.width - (railShown ? RAIL : 0) : 0,
  };
}

describe("a changed file beside the chat", () => {
  const ipad = { viewportWidth: 1180, touchScreen: true, finePointer: false, hasDivision: false };

  it("needs a wide touch screen without a mouse or a fold", () => {
    expect(canReadChangedFileBeside(ipad)).toBe(true);
    expect(canReadChangedFileBeside({ ...ipad, viewportWidth: 900 })).toBe(true);
    expect(canReadChangedFileBeside({ ...ipad, viewportWidth: 899 })).toBe(false);
    expect(canReadChangedFileBeside({ ...ipad, touchScreen: false })).toBe(false);
    expect(canReadChangedFileBeside({ ...ipad, finePointer: true })).toBe(false);
    expect(canReadChangedFileBeside({ ...ipad, hasDivision: true })).toBe(false);
  });

  it("gives an iPad on its side a 640 pt file and leaves the chat readable", () => {
    expect(readingWidths({ width: 1180 })).toEqual({ list: 0, chat: 488, file: 640 });
  });

  it("keeps the chat above its smallest width in the narrowest window that qualifies", () => {
    const { chat, file } = readingWidths({ width: 900 });
    expect(chat).toBeGreaterThanOrEqual(MIN_CHAT);
    expect(file).toBeGreaterThan(chat);
  });

  it.each([
    { width: 1050, listWidth: 320 },
    { width: 1050, listWidth: 600 },
    { width: 1180, listWidth: 320 },
  ])("docks the chat list again when it is opened over the file at $width", (input) => {
    const { list, chat, file } = readingWidths({ ...input, listOpen: true });
    expect(list).toBeGreaterThan(0);
    expect(chat).toBeGreaterThanOrEqual(MIN_CHAT);
    expect(file).toBeGreaterThanOrEqual(240);
    expect(list + chat + file).toBe(input.width);
  });
});
