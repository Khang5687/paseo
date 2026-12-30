import { createSwitchDriver } from "@/test/workspace-switch";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Dimensions } from "react-native";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { ToastProvider } from "@/contexts/toast-context";
import { createCoreRegistries } from "@/core-actions";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { DragProvider } from "@/dnd";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import { ShellLayoutProvider } from "@/shell-layout/provider";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { usePanelStore } from "@/stores/panel-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import {
  useWorkspaceRef,
  useWorkspaceScreenModel,
  WorkspaceProvider,
  WorkspaceScreenModelProvider,
} from "@/workspace/context";
import { workspaceRef } from "@/workspace/ref";
import { createTestWorkspaceScreenModel } from "@/workspace/screen-model/testing";
import { openExplorerSidebarView } from "@/workspace-tabs/explorer-sidebar";
import { NewTabLauncherProvider, type NewTabLauncher } from "@/workspace-tabs/launcher";
import { useWorkspaceLayoutTabs } from "../workspace-selectors";
import { DrawerThroughSwitch } from "./drawer-through-switch";
import { useWorkspaceExplorerControls, WorkspaceExplorer } from "./index";
import { makeShellIntent } from "./testing";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const WORKSPACE = workspaceRef("srv-explorer", "ws-explorer");

const INTENT = makeShellIntent();

const MODEL = createTestWorkspaceScreenModel(WORKSPACE);
const LAUNCHER: NewTabLauncher = {
  showChanges: false,
  showPullRequest: false,
  showBrowser: false,
  launch: MODEL.commands.create.launch,
};
const queryClient = new QueryClient();
const core = createCoreRegistries();

let root: Root | null = null;
let container: HTMLDivElement | null = null;

/** What the app provides around any screen. */
function AppProviders({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <CoreRegistriesProvider registries={core}>
          <ViewportProvider>
            <ShellLayoutProvider intent={INTENT} reconcileOverlayStore={false}>
              <DragProvider>
                <MobilePanelsProvider>{children}</MobilePanelsProvider>
              </DragProvider>
            </ShellLayoutProvider>
          </ViewportProvider>
        </CoreRegistriesProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

/** What the workspace screen and its shell provide around the Explorer. */
function WorkspaceProviders({ children }: { children: ReactNode }) {
  return (
    <WorkspaceProvider workspace={WORKSPACE}>
      <WorkspaceScreenModelProvider model={MODEL}>
        <NewTabLauncherProvider value={LAUNCHER}>{children}</NewTabLauncherProvider>
      </WorkspaceScreenModelProvider>
    </WorkspaceProvider>
  );
}

/** The Explorer on the inputs the shell gives it. */
function ShellExplorer({ workspace = WORKSPACE }: { workspace?: typeof WORKSPACE }) {
  const layoutTabs = useWorkspaceLayoutTabs(workspace.key);
  const { dockAction } = useWorkspaceExplorerControls();
  return (
    <WorkspaceExplorer
      isFocused
      isPaneFocused
      paneFocusSuspended={false}
      layoutTabs={layoutTabs}
      headerAction={dockAction}
    />
  );
}

async function mountExplorer() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        <WorkspaceProviders>
          <ShellExplorer />
        </WorkspaceProviders>
      </AppProviders>,
    );
  });
}

function dock(): Element | null {
  return document.querySelector('[data-testid="workspace-explorer-sidebar"]');
}

function filesTab(): Element | null {
  return dock()?.querySelector('[data-testid="workspace-tab-files"]') ?? null;
}

async function resize(width: number) {
  await page.viewport(width, 600);
  await expect.poll(() => Dimensions.get("window").width).toBe(width);
}

beforeEach(async () => {
  ensurePanelsRegistered();
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: {},
    sheetsByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    focusRestorationByWorkspace: {},
  });
  await resize(900);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  usePanelStore.getState().showMobileAgent();
});

describe("WorkspaceExplorer", () => {
  it("renders nothing until the workspace has an Explorer pane, then docks its tabs", async () => {
    await mountExplorer();
    expect(dock()).toBeNull();

    await act(async () => {
      openExplorerSidebarView({ isCompact: false, workspaceKey: WORKSPACE.key, view: "files" });
    });

    await expect.poll(filesTab).not.toBeNull();
  });

  it("closes the compact Explorer from the control in its own header", async () => {
    await resize(390);
    openExplorerSidebarView({ isCompact: true, workspaceKey: WORKSPACE.key, view: "files" });
    await mountExplorer();
    const close = document.querySelector<HTMLElement>('[data-testid="workspace-explorer-toggle"]');
    expect(close).not.toBeNull();

    await act(async () => {
      close?.click();
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
  });
});

it("waits for the chat to appear before mounting the destination's closed Explorer", async () => {
  await resize(390);
  openExplorerSidebarView({ isCompact: true, workspaceKey: WORKSPACE.key, view: "files" });
  usePanelStore.getState().showMobileAgent();
  const driver = createSwitchDriver(WORKSPACE);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const render = (children?: ReactNode) =>
    act(async () => {
      root?.render(
        <AppProviders>
          <driver.Provider>
            <WorkspaceProviders>{children}</WorkspaceProviders>
          </driver.Provider>
        </AppProviders>,
      );
    });
  await render();
  await driver.begin();
  await render(<ShellExplorer />);
  expect(dock()).toBeNull();
  await driver.reveal();
  await expect.poll(filesTab).not.toBeNull();
});

/** He taps another chat. It is on screen, and the closed Explorer he left is still there. */
async function leaveWorkspace() {
  await resize(390);
  const next = workspaceRef("srv-explorer", "ws-next");
  openExplorerSidebarView({ isCompact: true, workspaceKey: WORKSPACE.key, view: "files" });
  openExplorerSidebarView({ isCompact: true, workspaceKey: next.key, view: "files" });
  usePanelStore.getState().showMobileAgent();
  const driver = createSwitchDriver(next);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const show = (workspace: typeof WORKSPACE) =>
    act(async () => {
      root?.render(
        <AppProviders>
          <driver.Provider>
            <WorkspaceProvider workspace={workspace}>
              <WorkspaceScreenModelProvider model={createTestWorkspaceScreenModel(workspace)}>
                <NewTabLauncherProvider value={LAUNCHER}>
                  <ShellExplorer workspace={workspace} />
                </NewTabLauncherProvider>
              </WorkspaceScreenModelProvider>
            </WorkspaceProvider>
          </driver.Provider>
        </AppProviders>,
      );
    });
  await show(WORKSPACE);
  await expect.poll(filesTab).not.toBeNull();
  const left = dock();

  await driver.begin();
  await show(next);
  expect(dock()).toBe(left);

  await driver.reveal();
  expect(left?.isConnected).toBe(true);
  return { left, show, driver, next };
}

it("lets the closed Explorer of the workspace he leaves go a moment after the next one is on screen", async () => {
  const { left } = await leaveWorkspace();
  await expect.poll(() => left?.isConnected).toBe(false);
  await expect.poll(filesTab).not.toBeNull();
  expect(document.querySelectorAll('[data-testid="workspace-explorer-sidebar"]')).toHaveLength(1);
});

it("lets the Explorer he left go at once when he opens the new one", async () => {
  const { left, next } = await leaveWorkspace();
  await act(async () => {
    openExplorerSidebarView({ isCompact: true, workspaceKey: next.key, view: "files" });
  });
  expect(left?.isConnected).toBe(false);
  expect(filesTab()).not.toBeNull();
});

it("keeps the Explorer he left when he goes straight back", async () => {
  const { left, show, driver } = await leaveWorkspace();
  await driver.begin(WORKSPACE);
  await show(WORKSPACE);
  await driver.reveal();
  // Longer than the wait after which it would have gone.
  await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
  expect(left?.isConnected).toBe(true);
  expect(dock()).toBe(left);
});

it("leaves the closed drawer of the workspace he left on that workspace and its model", async () => {
  const next = workspaceRef("srv-explorer", "ws-next");
  const models = new Map([
    [createTestWorkspaceScreenModel(WORKSPACE), WORKSPACE.key],
    [createTestWorkspaceScreenModel(next), next.key],
  ]);
  const modelOf = (key: string) => [...models].find(([, owner]) => owner === key)![0];
  function Owner() {
    const { key } = useWorkspaceRef();
    const model = useWorkspaceScreenModel();
    return <span data-testid="owner">{`${key} on ${models.get(model)}`}</span>;
  }
  const owners = () =>
    [...document.querySelectorAll('[data-testid="owner"]')].map((element) => element.textContent);
  const driver = createSwitchDriver(next);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const show = (workspace: typeof WORKSPACE) =>
    act(async () => {
      root?.render(
        <driver.Provider>
          <WorkspaceProvider workspace={workspace}>
            <WorkspaceScreenModelProvider model={modelOf(workspace.key)}>
              <DrawerThroughSwitch workspace={workspace} needed={false}>
                <Owner />
              </DrawerThroughSwitch>
            </WorkspaceScreenModelProvider>
          </WorkspaceProvider>
        </driver.Provider>,
      );
    });
  const left = `${WORKSPACE.key} on ${WORKSPACE.key}`;
  const opened = `${next.key} on ${next.key}`;
  await show(WORKSPACE);
  expect(owners()).toEqual([left]);

  await driver.begin();
  await show(next);
  expect(owners()).toEqual([left]);

  await driver.reveal();
  expect(owners()).toEqual([left, opened]);
  await expect.poll(owners).toEqual([opened]);
});
