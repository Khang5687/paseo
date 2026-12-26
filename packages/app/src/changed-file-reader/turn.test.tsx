/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { array, assert as assertProperty, constantFrom, property } from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS } from "@/hooks/use-settings";
import { resolveWorkspaceLayoutMode } from "@/shell-layout/layout-mode";
import { solveShellLayout } from "@/shell-layout/solver";
import { ZERO_SAFE_AREA_INSETS } from "@/shell-layout/viewport-model";
import {
  findPaneById,
  findTabById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { openPreferredWorkspacePreview } from "@/workspace-tabs/open-beside";
import { revealWorkspaceTab } from "@/workspace-tabs/navigation";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { workspaceRef } from "@/workspace/ref";
import { useChangedFileReaderAvailability } from "./shell";
import { selectChangedFileBeside, useChangedFileReaderStore } from "./store";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));
vi.mock("@/hooks/pointer-capabilities", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/pointer-capabilities")>()),
  usePointerCapabilities: () => ({ touchScreen: true, finePointer: false }),
}));

const KEY = workspaceRef("server-1", "workspace-1").key;
const ON_ITS_SIDE = { width: 1180, height: 820 };
const UPRIGHT = { width: 820, height: 1180 };
const HALF = { width: 590, height: 820 };
const NO_ROOM = [UPRIGHT, HALF];
const FILES = ["src/alpha.ts", "src/beta.ts", "README.md"];
const CHAT: WorkspaceTabTarget = { kind: "agent", agentId: "agent-1" };
const TERMINAL: WorkspaceTabTarget = { kind: "terminal", terminalId: "terminal-1" };
const FULL_DIFF: WorkspaceTabTarget = { kind: "working_diff" };

type Size = typeof UPRIGHT;

function turnTo(size: Size) {
  const layout = solveShellLayout(
    {
      ...size,
      safeArea: ZERO_SAFE_AREA_INSETS,
      topBand: null,
      divisions: [],
      verticalBarEdge: "none",
      verticalBar: null,
      occlusions: [],
      fontScale: 1,
    },
    {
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
    },
  );
  const mode = resolveWorkspaceLayoutMode(layout);
  useWorkspaceLayoutStore.getState().setLayoutMode(mode === "compact" ? mode : "single-pane");
  renderHook(() => useChangedFileReaderAvailability(layout));
}

function goTo(target: WorkspaceTabTarget) {
  const store = useWorkspaceLayoutStore.getState();
  revealWorkspaceTab(KEY, store.openTab({ workspaceKey: KEY, target, intent: "reveal" }));
}

function tapInChanges(path: string) {
  openPreferredWorkspacePreview({
    workspaceKey: KEY,
    explorerSidebarPaneId: null,
    lastMainPaneId: "main",
    target: { kind: "working_diff", focusPath: path, focusRequestId: 1 },
    source: "diffs",
    preferences: DEFAULT_APP_SETTINGS.openInSidePane,
  });
}

function onScreen() {
  const { root } = useWorkspaceLayoutStore.getState().layoutByWorkspace[KEY];
  const pane = findPaneById(root, "main");
  const front = pane?.focusedTabId ? findTabById(root, pane.focusedTabId)?.target : undefined;
  return {
    beside: selectChangedFileBeside(useChangedFileReaderStore.getState(), KEY),
    front: front?.kind,
    diffTabOn: front?.kind === "working_diff" ? front.focusPath : undefined,
    tabs: pane?.tabIds.map((tabId) => findTabById(root, tabId)?.target.kind),
  };
}

function startOver() {
  useWorkspaceLayoutStore.setState({
    layoutMode: "single-pane",
    sheetsByWorkspace: {},
    layoutByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
  });
  useChangedFileReaderStore.setState(useChangedFileReaderStore.getInitialState());
  turnTo(ON_ITS_SIDE);
  goTo(CHAT);
}

beforeEach(startOver);

const file = constantFrom(...FILES);

describe("turning the iPad with a changed file open", () => {
  it("rule: the file he reads stays on screen, once, and turning back leaves no tab behind", () => {
    assertProperty(
      property(
        file,
        constantFrom(CHAT, TERMINAL),
        constantFrom(true, false),
        array(constantFrom(...NO_ROOM), { minLength: 1, maxLength: 3 }),
        array(constantFrom("chat", "terminal", ...FILES), { maxLength: 4 }),
        (path, under, hasDiffTab, sizes, steps) => {
          startOver();
          goTo(TERMINAL);
          if (hasDiffTab) goTo(FULL_DIFF);
          goTo(under);
          tapInChanges(path);
          const before = onScreen();
          expect(before).toMatchObject({ beside: path, front: under.kind });

          for (const size of sizes) turnTo(size);
          expect(onScreen()).toMatchObject({ beside: null, diffTabOn: path });

          let reading = path;
          let front = under.kind;
          for (const step of steps) {
            if (step === "chat" || step === "terminal") {
              goTo(step === "chat" ? CHAT : TERMINAL);
              front = step === "chat" ? CHAT.kind : TERMINAL.kind;
            } else {
              tapInChanges(step);
              reading = step;
              front = under.kind;
            }
          }
          turnTo(ON_ITS_SIDE);
          expect(onScreen()).toMatchObject({ beside: reading, front, tabs: before.tabs });
        },
      ),
    );
  });

  it("shows the file as the Diff tab upright, and beside the chat again on its side", () => {
    tapInChanges("src/alpha.ts");
    turnTo(UPRIGHT);
    expect(onScreen()).toEqual({
      beside: null,
      front: "working_diff",
      diffTabOn: "src/alpha.ts",
      tabs: ["agent", "working_diff"],
    });
    turnTo(ON_ITS_SIDE);
    expect(onScreen()).toEqual({
      beside: "src/alpha.ts",
      front: "agent",
      diffTabOn: undefined,
      tabs: ["agent"],
    });
  });

  it("keeps a file closed when he closed its tab upright", () => {
    tapInChanges("src/alpha.ts");
    turnTo(UPRIGHT);
    const { root } = useWorkspaceLayoutStore.getState().layoutByWorkspace[KEY];
    useWorkspaceLayoutStore.getState().closeTab(KEY, findPaneById(root, "main")!.focusedTabId!);
    turnTo(ON_ITS_SIDE);
    expect(onScreen()).toMatchObject({ beside: null, front: "agent", tabs: ["agent"] });
  });
});
