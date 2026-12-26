import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, describe, expect, it } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { i18n } from "@/i18n/i18next";
import {
  createNativePointerCapabilitiesSource,
  createPointerCapabilitiesSource,
  PointerCapabilitiesProvider,
} from "@/hooks/pointer-capabilities";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { sidebarMetrics } from "./sidebar-metrics";
import {
  resolveTrailingActionVisibility,
  SidebarWorkspaceRowContent,
  SidebarWorkspaceRowFrame,
} from "./sidebar-workspace-row-content";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The title's line for the test theme's text size; it grows with the interface text. */
const TITLE_LINE = sidebarMetrics(16).titleLine;

const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);

afterEach(() => {
  act(() => {
    root.render(null);
  });
});

function makeWorkspace(): SidebarWorkspaceEntry {
  return {
    workspaceKey: "srv-1:ws-1",
    serverId: "srv-1",
    workspaceId: "ws-1",
    projectViewKey: "prj-1",
    projectName: "Project 1",
    projectRootPath: "/repo/prj-1",
    workspaceDirectory: "/repo/prj-1/ws-1",
    workspaceDirectoryLabel: "ws-1",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "ws-1",
    title: null,
    currentBranch: null,
    statusBucket: "done",
    statusEnteredAt: null,
    waitingOn: 0,
    heartbeatCount: 0,
    createdAt: null,
    lastUserMessageAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    nextRunAt: null,
    waitingOnJob: null,
  };
}

const queryClient = new QueryClient();
const touchScreen = createNativePointerCapabilitiesSource();
const mouse = createPointerCapabilitiesSource((query) =>
  window.matchMedia(query.includes("hover") ? "all" : "not all"),
);

const newWorkspace: SidebarWorkspaceEntry = {
  ...makeWorkspace(),
  name: "Rename the photo picker and move the camera button",
  isNew: true,
};
const newRowStyle = { width: 240 };
const newRow = (
  <View testID="row" style={newRowStyle}>
    <SidebarWorkspaceRowContent
      workspace={newWorkspace}
      backdrop="canvasSidebar"
      isHovered={false}
      isLoading={false}
    />
  </View>
);

describe("SidebarWorkspaceRowContent", () => {
  async function renderNewRow(pointer: typeof mouse): Promise<HTMLElement> {
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <QueryClientProvider client={queryClient}>
            <SafeAreaProvider>
              <PointerCapabilitiesProvider value={pointer}>
                <CompactViewportContext.Provider value={false}>
                  {newRow}
                </CompactViewportContext.Provider>
              </PointerCapabilitiesProvider>
            </SafeAreaProvider>
          </QueryClientProvider>
        </I18nextProvider>,
      );
    });
    return document.querySelector<HTMLElement>('[data-testid="row"]')!;
  }

  const byTestId = (row: HTMLElement, id: string) =>
    row.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("gives the name two lines and marks a new chat with a dot alone on a wide touch screen", async () => {
    const row = await renderNewRow(touchScreen);

    expect(byTestId(row, "sidebar-workspace-title-srv-1:ws-1")!.offsetHeight).toBe(2 * TITLE_LINE);
    const mark = byTestId(row, "sidebar-workspace-new-srv-1:ws-1")!;
    expect(mark.textContent).toBe("");
    expect(mark.getAttribute("aria-label")).toBe("New");
  });

  it("keeps the name on one line and the word New under a mouse", async () => {
    const row = await renderNewRow(mouse);

    expect(byTestId(row, "sidebar-workspace-title-srv-1:ws-1")!.offsetHeight).toBe(TITLE_LINE);
    expect(byTestId(row, "sidebar-workspace-new-srv-1:ws-1")!.textContent).toBe("New");
  });
});

describe("resolveTrailingActionVisibility", () => {
  const archivingRow = {
    workspace: makeWorkspace(),
    trailing: "none",
    hasArchiveAction: true,
    isHovered: false,
    isTouchPlatform: false,
    showShortcut: false,
    showArchiveIndicator: true,
  } as const;

  it("ends the name before the spinner of a row that a background picture shows through", () => {
    // The scrim that hides the name's end has no color to paint with there.
    expect(resolveTrailingActionVisibility({ ...archivingRow, isSeeThrough: true })).toMatchObject({
      showArchivingSpinner: true,
      showScrim: false,
      reserveSlotWidth: "actions",
    });
    expect(resolveTrailingActionVisibility(archivingRow)).toMatchObject({
      showArchivingSpinner: true,
      showScrim: true,
      reserveSlotWidth: "none",
    });
  });
});

describe("SidebarWorkspaceRowFrame", () => {
  it("ignores touch pointerenter/pointerleave events and bypasses WorkspaceHoverCard when compact", async () => {
    const workspace = makeWorkspace();
    const states: boolean[] = [];

    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <SafeAreaProvider>
            <CompactViewportContext.Provider value={true}>
              <View testID="frame-host">
                <SidebarWorkspaceRowFrame workspace={workspace}>
                  {({ isHovered, hoverHandlers }) => {
                    states.push(isHovered);
                    return (
                      <View
                        testID="row-hover-target"
                        data-hovered={isHovered ? "true" : "false"}
                        {...hoverHandlers}
                      />
                    );
                  }}
                </SidebarWorkspaceRowFrame>
              </View>
            </CompactViewportContext.Provider>
          </SafeAreaProvider>
        </I18nextProvider>,
      );
    });

    const host = document.querySelector<HTMLElement>('[data-testid="frame-host"]');
    const target = document.querySelector<HTMLElement>('[data-testid="row-hover-target"]');
    expect(host).not.toBeNull();
    expect(target).not.toBeNull();
    // WorkspaceHoverCard bypassed when revealsWithoutHover is true: row-hover-target is direct child of frame-host.
    expect(target?.parentElement).toBe(host);
    expect(states[states.length - 1]).toBe(false);

    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }),
      );
    });
    expect(states[states.length - 1]).toBe(false);

    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
      );
    });
    expect(states[states.length - 1]).toBe(true);

    // Touch leave must not clear an active mouse hover.
    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerout", { bubbles: true, pointerType: "touch" }),
      );
    });
    expect(states[states.length - 1]).toBe(true);

    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse" }),
      );
    });
    expect(states[states.length - 1]).toBe(false);
  });
});
