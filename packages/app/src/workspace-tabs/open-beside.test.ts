import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { selectChangedFileBeside, useChangedFileReaderStore } from "@/changed-file-reader/store";
import { DEFAULT_APP_SETTINGS } from "@/hooks/use-settings";
import { setPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import {
  openPreferredWorkspacePreview,
  openPreferredWorkspaceTarget,
  openWorkspaceTargetBeside,
} from "@/workspace-tabs/open-beside";
import { workspaceRef } from "@/workspace/ref";

const WORKSPACE = workspaceRef("server-1", "workspace-1");
const WORKSPACE_KEY = WORKSPACE.key;

beforeEach(() => {
  useWorkspaceLayoutStore.setState({
    layoutMode: "split-panes",
    sheetsByWorkspace: {},
    layoutByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
  });
});

describe("openPreferredWorkspacePreview", () => {
  it("opens a compact file preview in the sheet instead of replacing the active file tab", () => {
    const store = useWorkspaceLayoutStore.getState();
    const fileTabId = store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "src/open.ts" },
      intent: "reveal",
    });
    store.setLayoutMode("compact");

    const tabId = openPreferredWorkspacePreview({
      workspaceKey: WORKSPACE_KEY,
      explorerSidebarPaneId: "explorer",
      lastMainPaneId: "main",
      target: { kind: "file", path: "src/preview.ts" },
      source: "explorerFiles",
      preferences: DEFAULT_APP_SETTINGS.openInSidePane,
    });

    const state = useWorkspaceLayoutStore.getState();
    expect(state.sheetsByWorkspace[WORKSPACE_KEY]?.at(-1)?.tab).toMatchObject({
      tabId,
      target: { kind: "file", path: "src/preview.ts" },
    });
    const root = state.layoutByWorkspace[WORKSPACE_KEY].root;
    expect(findPaneById(root, "main")?.tabIds).toEqual([fileTabId]);
    expect(collectAllTabs(root).find((tab) => tab.tabId === fileTabId)?.target).toEqual({
      kind: "file",
      path: "src/open.ts",
    });
  });
});

describe("a file tapped in Changes", () => {
  function tapChangedFile() {
    const store = useWorkspaceLayoutStore.getState();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "src/open.ts" },
      intent: "reveal",
    });
    openPreferredWorkspacePreview({
      workspaceKey: WORKSPACE_KEY,
      explorerSidebarPaneId: "explorer",
      lastMainPaneId: "main",
      target: { kind: "working_diff", focusPath: "src/changed.ts", focusRequestId: 1 },
      source: "diffs",
      preferences: DEFAULT_APP_SETTINGS.openInSidePane,
    });
    const { root } = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY];
    const chatPaneTabIds = findPaneById(root, "main")?.tabIds ?? [];
    return {
      beside: selectChangedFileBeside(useChangedFileReaderStore.getState(), WORKSPACE_KEY),
      tabKinds: collectAllTabs(root)
        .filter((tab) => chatPaneTabIds.includes(tab.tabId))
        .map((tab) => tab.target.kind),
    };
  }

  afterEach(() => useChangedFileReaderStore.setState({ available: false, pathByWorkspace: {} }));

  it("opens beside the chat and takes no tab where there is room", () => {
    useChangedFileReaderStore.setState({ available: true, pathByWorkspace: {} });
    expect(tapChangedFile()).toEqual({ beside: "src/changed.ts", tabKinds: ["file"] });
  });

  it("scrolls the full diff when that is what the pane shows", () => {
    useChangedFileReaderStore.setState({ available: true, pathByWorkspace: {} });
    useWorkspaceLayoutStore.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "working_diff" },
      intent: "reveal",
    });

    openPreferredWorkspacePreview({
      workspaceKey: WORKSPACE_KEY,
      explorerSidebarPaneId: "explorer",
      lastMainPaneId: "main",
      target: { kind: "working_diff", focusPath: "src/changed.ts", focusRequestId: 1 },
      source: "diffs",
      preferences: DEFAULT_APP_SETTINGS.openInSidePane,
    });

    expect(selectChangedFileBeside(useChangedFileReaderStore.getState(), WORKSPACE_KEY)).toBeNull();
    const { root } = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY];
    const diffs = collectAllTabs(root).filter((tab) => tab.target.kind === "working_diff");
    expect(diffs.map((tab) => tab.target)).toEqual([
      { kind: "working_diff", focusPath: "src/changed.ts", focusRequestId: 1 },
    ]);
  });

  it("opens as a tab everywhere else", () => {
    useChangedFileReaderStore.setState({ available: false, pathByWorkspace: {} });
    expect(tapChangedFile()).toEqual({ beside: null, tabKinds: ["file", "working_diff"] });
  });
});

describe("previews under a sheet with unsaved work", () => {
  const sheetTarget = { kind: "file" as const, path: "src/draft.ts" };
  let sheetTabId: string | null = null;

  afterEach(() => {
    if (sheetTabId) {
      setPanelInstanceAttributes({ workspace: WORKSPACE, tabId: sheetTabId }, { modified: false });
    }
    sheetTabId = null;
  });

  function previewFile(path: string): string | null {
    return openPreferredWorkspacePreview({
      workspaceKey: WORKSPACE_KEY,
      explorerSidebarPaneId: "explorer",
      lastMainPaneId: "main",
      target: { kind: "file", path },
      source: "explorerFiles",
      preferences: DEFAULT_APP_SETTINGS.openInSidePane,
    });
  }

  it("stacks link previews over the sheet instead of dropping its unsaved work", () => {
    const store = useWorkspaceLayoutStore.getState();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "terminal", terminalId: "term-1" },
      intent: "reveal",
    });
    store.setLayoutMode("compact");
    sheetTabId = store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: sheetTarget,
      intent: "reveal",
    });
    setPanelInstanceAttributes(
      { workspace: WORKSPACE, tabId: sheetTabId ?? "" },
      { modified: true },
    );

    previewFile("src/first.ts");
    previewFile("src/second.ts");

    const state = useWorkspaceLayoutStore.getState();
    expect(state.sheetsByWorkspace[WORKSPACE_KEY]?.map((sheet) => sheet.tab.target)).toEqual([
      sheetTarget,
      { kind: "file", path: "src/first.ts" },
      { kind: "file", path: "src/second.ts" },
    ]);
    const root = state.layoutByWorkspace[WORKSPACE_KEY].root;
    expect(findPaneById(root, "main")?.tabIds).toHaveLength(1);
  });
});

describe("opening beside", () => {
  const sidePreference = { ...DEFAULT_APP_SETTINGS.openInSidePane, subagents: true };

  function openSubagentWithSidePreference(): string | null {
    useWorkspaceLayoutStore.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "src/open.ts" },
      intent: "reveal",
    });
    return openPreferredWorkspaceTarget({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "src/subagent.ts" },
      source: "subagents",
      preferences: sidePreference,
    });
  }

  function paneIdHolding(tabId: string | null): string | undefined {
    const root = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY].root;
    return collectAllPanes(root).find((pane) => pane.tabIds.includes(tabId ?? ""))?.id;
  }

  it("follows the side preference where the workspace renders split panes", () => {
    useWorkspaceLayoutStore.getState().setLayoutMode("split-panes");

    const tabId = openSubagentWithSidePreference();

    const sidePaneId = useWorkspaceLayoutStore.getState().sidePaneIdByWorkspace[WORKSPACE_KEY];
    expect(sidePaneId).toEqual(expect.any(String));
    expect(paneIdHolding(tabId)).toBe(sidePaneId);
  });

  it("keeps a single-pane workspace in one pane despite the side preference", () => {
    useWorkspaceLayoutStore.getState().setLayoutMode("single-pane");

    const preferredTabId = openSubagentWithSidePreference();
    const besideTabId = openWorkspaceTargetBeside({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "src/beside.ts" },
    });

    expect(useWorkspaceLayoutStore.getState().sidePaneIdByWorkspace[WORKSPACE_KEY]).toBeFalsy();
    expect(paneIdHolding(preferredTabId)).toBe("main");
    expect(paneIdHolding(besideTabId)).toBe("main");
  });
});
