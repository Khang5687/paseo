import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { takeChatFindRequest } from "@/agent-stream/chat-find/request";
import { ToastProvider } from "@/contexts/toast-context";
import { createCoreRegistries } from "@/core-actions";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import type { WorkspaceCompactHeaderTabs } from "@/screens/workspace/adaptive-workspace-chrome";
import { usePanelStore } from "@/stores/panel-store";
import { WindowLayoutActionsHost, type WindowLayout } from "@/window-layout";
import { WindowLayoutContext } from "@/window-layout/context";
import { WorkspaceProvider, WorkspaceScreenModelProvider } from "@/workspace/context";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import { createTestWorkspaceScreenModel } from "@/workspace/screen-model/testing";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { WorkspaceHeaderFields } from "./header-fields";
import { WorkspaceCompactHeader } from ".";

void i18n;
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: () => "" }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const WORKSPACE = workspaceRef("srv-header", "ws-header");
const NEXT_WORKSPACE = workspaceRef("srv-header", "ws-next");
let headerRenders = 0;
const FIELDS: WorkspaceHeaderFields = {
  isLoading: false,
  // The header reads its title on every render, so this counts the header's own renders.
  get title() {
    headerRenders++;
    return "Fix login";
  },
  subtitle: "Project",
  isSubtitleDistinct: true,
  isGitCheckout: false,
  currentBranchName: null,
};
const PANE_TABS: WorkspaceCompactHeaderTabs = {
  tabs: [{ key: "draft-1", tabId: "draft-1", kind: "draft", target: draftTarget() }],
  activeTabKey: "draft-1",
  actions: { closeAbove: noop, closeBelow: noop, closeOthers: noop },
};
const CHAT_TAB: WorkspaceTabDescriptor = {
  key: "agent-1",
  tabId: "agent-1",
  kind: "agent",
  target: { kind: "agent", agentId: "agent-1" },
};
const NO_TERMINAL_IDS: string[] = [];
const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1280, height: 800 };

/** A window with a trailing bar. Its bounds have to match the viewport, or it reads as stale. */
function windowWithBar(size: typeof PHONE): WindowLayout {
  return {
    bounds: { x: 0, y: 0, ...size },
    verticalBarEdge: "trailing",
    verticalBar: { x: 20, y: 20, width: 44, height: 400 },
    divisions: [],
  };
}
const PHONE_WINDOW = windowWithBar(PHONE);
const WIDE_WINDOW = windowWithBar(WIDE);
/** A phone: its actions stand in the header. */
const PHONE_WITHOUT_BAR: WindowLayout = {
  bounds: { x: 0, y: 0, ...PHONE },
  verticalBarEdge: "none",
  verticalBar: null,
  divisions: [],
};

function draftTarget() {
  return { kind: "draft" as const, draftId: "draft-1" };
}

function noop() {}

const queryClient = new QueryClient();
const core = createCoreRegistries();
const models = new Map(
  [WORKSPACE, NEXT_WORKSPACE].map((ref) => [ref, createTestWorkspaceScreenModel(ref)]),
);
const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);
const initialPanel = usePanelStore.getState();

// Panel presentation only hides window actions on a phone-sized window.
beforeEach(() => page.viewport(PHONE.width, PHONE.height));

afterEach(async () => {
  await act(async () => root.render(null));
  usePanelStore.setState(initialPanel, true);
});

/** Mirrors the app: the window action host sits above the workspace providers. */
function App({
  layout,
  workspace,
  children,
}: {
  layout: WindowLayout;
  workspace: WorkspaceRef;
  children: ReactNode;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <CoreRegistriesProvider registries={core}>
        <ToastProvider>
          <PortalProvider>
            <WindowLayoutContext.Provider value={layout}>
              <WindowLayoutActionsHost />
              <Workspace workspace={workspace}>{children}</Workspace>
            </WindowLayoutContext.Provider>
          </PortalProvider>
        </ToastProvider>
      </CoreRegistriesProvider>
    </QueryClientProvider>
  );
}

function Workspace({ workspace, children }: { workspace: WorkspaceRef; children: ReactNode }) {
  return (
    <WorkspaceProvider workspace={workspace}>
      <WorkspaceScreenModelProvider model={models.get(workspace)!}>
        {children}
      </WorkspaceScreenModelProvider>
    </WorkspaceProvider>
  );
}

async function renderHeader({
  isFocused = true,
  headerVariant = "compact" as "compact" | "full",
  activeTab = null as WorkspaceTabDescriptor | null,
  paneTabs = null as WorkspaceCompactHeaderTabs | null,
  layout = PHONE_WINDOW,
  workspace = WORKSPACE,
} = {}) {
  ensurePanelsRegistered();
  await act(async () =>
    root.render(
      <App layout={layout} workspace={workspace}>
        <WorkspaceCompactHeader
          headerVariant={headerVariant}
          isFocused={isFocused}
          fields={FIELDS}
          activeTab={activeTab}
          paneTabs={paneTabs}
          liveTerminalIds={NO_TERMINAL_IDS}
          createTerminalDisabled={false}
          explorerAction={null}
          inDesktopTitlebar={false}
          showWorkspaceSetup={false}
          onOpenSetupTab={noop}
          onReloadAgent={noop}
        />
      </App>,
    ),
  );
}

type PanelCommand = "showMobileAgent" | "showMobileAgentList" | "showMobileFileExplorer";

async function showPanel(command: PanelCommand) {
  await act(async () => usePanelStore.getState()[command]());
}

it("draws the tab switcher in the window bar, outside the workspace providers", async () => {
  await showPanel("showMobileAgent");
  await renderHeader({ paneTabs: PANE_TABS });

  const bar = page.getByTestId("workspace-vertical-actions");
  await expect.element(bar.getByTestId("workspace-tab-switcher-trigger")).toBeVisible();
});

it("updates window actions on panel changes without rendering the header", async () => {
  const menu = page.getByTestId("workspace-header-menu-trigger");
  await showPanel("showMobileAgent");
  await renderHeader({ headerVariant: "full" });
  await expect.element(menu).toBeVisible();
  const rendersBeforePanelChanges = headerRenders;
  await showPanel("showMobileAgentList");
  await expect.element(menu).not.toBeVisible();
  await showPanel("showMobileAgent");
  await expect.element(menu).toBeVisible();
  await showPanel("showMobileFileExplorer");
  await expect.element(menu).not.toBeVisible();
  expect(headerRenders).toBe(rendersBeforePanelChanges);

  // A wide window draws the actions whichever panel the phone layout last had open.
  await page.viewport(WIDE.width, WIDE.height);
  await renderHeader({ headerVariant: "full", layout: WIDE_WINDOW });
  await expect.element(menu).toBeVisible();
  const rendersBeforeFocusChange = headerRenders;
  await renderHeader({ headerVariant: "full", layout: WIDE_WINDOW, isFocused: false });
  await expect.element(menu).not.toBeVisible();
  // The counter moves when the header does render, so the equality above measured something.
  expect(headerRenders).toBeGreaterThan(rendersBeforeFocusChange);
});

it("keeps its tab switcher mounted and closed when rebound to another workspace", async () => {
  // A wide window opens the switcher as a popover, which needs no sheet host.
  await page.viewport(WIDE.width, WIDE.height);
  await showPanel("showMobileAgent");
  await renderHeader({ paneTabs: PANE_TABS, layout: WIDE_WINDOW });
  const switcherAction = page.getByTestId("workspace-tab-switcher-new-agent");
  // The harness has no app layout, so the header overlaps the window bar: click the node.
  const trigger = page.getByTestId("workspace-tab-switcher-trigger");
  await act(async () => (trigger.element() as HTMLElement).click());
  await expect.element(switcherAction).toBeInTheDocument();

  const mounted = trigger.element();

  await renderHeader({ paneTabs: PANE_TABS, layout: WIDE_WINDOW, workspace: NEXT_WORKSPACE });
  await expect.element(switcherAction).not.toBeInTheDocument();
  expect(trigger.element()).toBe(mounted);
});

it("keeps its menu button mounted and closed when rebound to another workspace", async () => {
  await showPanel("showMobileAgent");
  await renderHeader({ paneTabs: PANE_TABS });
  const menu = page.getByTestId("workspace-header-menu-trigger");
  await act(async () => menu.click());
  await expect.element(menu).toHaveAttribute("aria-expanded", "true");

  const mounted = menu.element();

  await renderHeader({ paneTabs: PANE_TABS, workspace: NEXT_WORKSPACE });
  await expect.element(menu).toHaveAttribute("aria-expanded", "false");
  expect(menu.element()).toBe(mounted);
});

it("finds in the open chat from its title on touch layouts, and only there", async () => {
  await showPanel("showMobileAgent");
  const find = page.getByRole("button", { name: "Find in this chat" });

  await renderHeader({ activeTab: PANE_TABS.tabs[0] });
  await expect.element(find).not.toBeInTheDocument();

  await renderHeader({ activeTab: CHAT_TAB });
  const target = find.element().getBoundingClientRect();
  expect(target.height).toBeGreaterThanOrEqual(44);
  expect(target.width).toBeGreaterThanOrEqual(44);
  const title = page.getByTestId("workspace-header-title").element().getBoundingClientRect();
  expect(target.left).toBeLessThanOrEqual(title.left);
  expect(target.right).toBeGreaterThan(title.right);
  await act(async () => find.click());
  expect(takeChatFindRequest({ serverId: WORKSPACE.serverId, agentId: "agent-1" })).toBe(true);

  // This test runs with a mouse, so a wide window is a desktop.
  await page.viewport(WIDE.width, WIDE.height);
  await renderHeader({ activeTab: CHAT_TAB, layout: WIDE_WINDOW });
  await expect.element(find).not.toBeInTheDocument();
});

it("gives the tab switcher's place to the title while one chat is open on a phone", async () => {
  await page.viewport(360, 792);
  await showPanel("showMobileAgent");
  const trigger = page.getByTestId("workspace-tab-switcher-trigger");
  const twoTabs = { ...PANE_TABS, tabs: [CHAT_TAB, PANE_TABS.tabs[0]] };
  await renderHeader({ paneTabs: twoTabs, activeTab: CHAT_TAB, layout: PHONE_WITHOUT_BAR });
  await expect.element(trigger).toBeVisible();
  const find = page.getByRole("button", { name: "Find in this chat" });
  const widthOf = (locator: typeof find) => locator.element().getBoundingClientRect().width;
  const [titleWidth, triggerWidth] = [widthOf(find), widthOf(trigger)];

  const onlyChat = { ...PANE_TABS, tabs: [CHAT_TAB], activeTabKey: "agent-1" };
  await renderHeader({ paneTabs: onlyChat, activeTab: CHAT_TAB, layout: PHONE_WITHOUT_BAR });
  await expect.element(trigger).not.toBeInTheDocument();
  expect(widthOf(find)).toBe(titleWidth + triggerWidth);
});
