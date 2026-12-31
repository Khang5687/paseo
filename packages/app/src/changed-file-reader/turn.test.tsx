/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { array, assert as assertProperty, constantFrom, property, record, tuple } from "fast-check";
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
const OTHER_KEY = workspaceRef("server-1", "workspace-2").key;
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

function goTo(target: WorkspaceTabTarget, workspaceKey = KEY) {
  const store = useWorkspaceLayoutStore.getState();
  revealWorkspaceTab(workspaceKey, store.openTab({ workspaceKey, target, intent: "reveal" }));
}

function tapInChanges(path: string, workspaceKey = KEY) {
  openPreferredWorkspacePreview({
    workspaceKey,
    explorerSidebarPaneId: null,
    lastMainPaneId: "main",
    target: { kind: "working_diff", focusPath: path, focusRequestId: 1 },
    source: "diffs",
    preferences: DEFAULT_APP_SETTINGS.openInSidePane,
  });
}

function onScreen(workspaceKey = KEY) {
  const { root } = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  const pane = findPaneById(root, "main");
  const front = pane?.focusedTabId ? findTabById(root, pane.focusedTabId)?.target : undefined;
  return {
    beside: selectChangedFileBeside(useChangedFileReaderStore.getState(), workspaceKey),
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
  goTo(CHAT, OTHER_KEY);
}

beforeEach(startOver);

interface ReadingChat {
  path: string;
  under: WorkspaceTabTarget;
  hasDiffTab: boolean;
}

const chat = record<ReadingChat>({
  path: constantFrom(...FILES),
  under: constantFrom(CHAT, TERMINAL),
  hasDiffTab: constantFrom(true, false),
});

/** He reads a file beside this chat. Returns what he should see, there and after each step. */
function readIn(key: string, { path, under, hasDiffTab }: ReadingChat) {
  goTo(TERMINAL, key);
  if (hasDiffTab) goTo(FULL_DIFF, key);
  goTo(under, key);
  tapInChanges(path, key);
  const { tabs } = onScreen(key);
  expect(onScreen(key)).toMatchObject({ beside: path, front: under.kind });
  return { key, under: under.kind, tabs, hasDiffTab, reading: path, front: under.kind };
}

describe("turning the iPad with a changed file open", () => {
  it("rule: in each chat the file he reads stays on screen, once, and turning back leaves no tab behind", () => {
    assertProperty(
      property(
        tuple(chat, chat),
        array(constantFrom(...NO_ROOM), { minLength: 1, maxLength: 3 }),
        array(tuple(constantFrom(0, 1), constantFrom("chat", "terminal", "full diff", ...FILES)), {
          maxLength: 6,
        }),
        (chats, sizes, steps) => {
          startOver();
          const open = [readIn(KEY, chats[0]), readIn(OTHER_KEY, chats[1])];

          for (const size of sizes) turnTo(size);
          for (const { key, reading } of open) {
            expect(onScreen(key)).toMatchObject({ beside: null, diffTabOn: reading });
          }

          for (const [index, step] of steps) {
            const at = open[index];
            if (step === "chat" || step === "terminal") {
              const target = step === "chat" ? CHAT : TERMINAL;
              goTo(target, at.key);
              at.front = target.kind;
            } else if (step === "full diff") {
              goTo(FULL_DIFF, at.key);
              Object.assign(at, { reading: null, front: FULL_DIFF.kind });
            } else {
              tapInChanges(step, at.key);
              Object.assign(at, { reading: step, front: at.under });
            }
          }
          turnTo(ON_ITS_SIDE);
          for (const { key, reading, front, tabs, hasDiffTab } of open) {
            const isFullDiffOpen = reading === null && !hasDiffTab;
            expect(onScreen(key)).toMatchObject({
              beside: reading,
              front,
              tabs: isFullDiffOpen ? [...tabs!, FULL_DIFF.kind] : tabs,
            });
          }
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

  it("keeps the file in his own Diff tab when nothing is under it", () => {
    tapInChanges("src/alpha.ts");
    goTo(FULL_DIFF);
    expect(onScreen()).toMatchObject({ beside: "src/alpha.ts", front: "working_diff" });
    turnTo(UPRIGHT);
    turnTo(ON_ITS_SIDE);
    expect(onScreen()).toMatchObject({
      beside: null,
      front: "working_diff",
      diffTabOn: "src/alpha.ts",
    });
  });

  it("leaves a file first opened upright in its tab, also after an earlier turn", () => {
    tapInChanges("src/alpha.ts");
    turnTo(UPRIGHT);
    turnTo(ON_ITS_SIDE);
    useChangedFileReaderStore.getState().close(KEY);
    turnTo(UPRIGHT);
    tapInChanges("src/beta.ts");
    turnTo(ON_ITS_SIDE);
    expect(onScreen()).toMatchObject({ beside: null, diffTabOn: "src/beta.ts" });
  });

  it("makes no tab for a chat he archived", () => {
    tapInChanges("src/alpha.ts");
    useWorkspaceLayoutStore.getState().purgeWorkspace(KEY);
    turnTo(UPRIGHT);
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[KEY]).toBeUndefined();
  });
});
