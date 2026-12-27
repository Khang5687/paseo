import React, { act, useState, type PropsWithChildren } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PortalProvider } from "@gorhom/portal";
import { I18nextProvider } from "react-i18next";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { SidebarModelProvider, SidebarWorkspaceList } from "@/components/sidebar/workspaces";
import type { DraggableListProps } from "@/components/draggable-list.types";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreActionsProvider } from "@/core-actions";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { seedRuntimeWorkspaces, seedSessionWorkspaces } from "@/test/seed-session";
import { WindowChromeProvider } from "@/utils/desktop-window";

// Rows the drag lists went over. A list that renders asks every row for its key, whether or not the
// row's own content is memoized; the wrappers around each row are what made this slow.
const rows = vi.hoisted(() => ({ visited: 0 }));

// Phones build the sidebar from the native list and its patched source, so this file runs those in
// the browser instead of the web list. The package's web entry is the unpatched build.
vi.mock("react-native-draggable-flatlist", () =>
  vi.importActual("react-native-draggable-flatlist/src"),
);
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {}, impactAsync: async () => {} }));
vi.mock("@/components/draggable-list", async () => {
  const { DraggableList } = await import("@/components/draggable-list.native");
  function CountedDraggableList<T>({ keyExtractor, ...props }: DraggableListProps<T>) {
    const counted = React.useCallback<DraggableListProps<T>["keyExtractor"]>(
      (item, index) => {
        rows.visited += 1;
        return keyExtractor(item, index);
      },
      [keyExtractor],
    );
    return <DraggableList {...props} keyExtractor={counted} />;
  }
  return { DraggableList: CountedDraggableList };
});

const SERVER = "srv-open-close";
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const ROOT_STYLE = { flex: 1, height: "100%" as const };
const BOX = { width: 390, height: 700 };

function makeWorkspace(id: string, name: string): WorkspaceDescriptor {
  return {
    id,
    name,
    createdAt: new Date("2026-12-10T00:00:00.000Z"),
    lastUserMessageAt: new Date("2026-12-10T00:00:00.000Z"),
    projectId: "prj-open-close",
    projectDisplayName: "paseo",
    projectRootPath: "/repo/paseo",
    workspaceDirectory: `/repo/paseo/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    status: "done",
    statusEnteredAt: new Date("2026-12-10T00:00:00.000Z"),
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function seedHost(workspaces: WorkspaceDescriptor[]): void {
  const now = "2026-12-10T00:00:00.000Z";
  const client = {
    getLastServerInfoMessage: () => null,
    isConnected: true,
    on: () => () => {},
    subscribeRawMessages: () => () => {},
    observeEvents: () => ({ subscribe: () => () => {}, release: async () => {} }),
    listLabels: async () => ({ labels: [] }),
    listProjects: async () => ({ projects: [] }),
    listWorkspaces: async () => ({ workspaces: [] }),
  } as unknown as DaemonClient;
  const runtime = getHostRuntimeStore() as unknown as {
    setHostsAndSync: (hosts: unknown[]) => void;
    controllers: Map<string, { updateSnapshot: (patch: Record<string, unknown>) => void }>;
  };
  act(() => {
    runtime.setHostsAndSync([
      {
        serverId: SERVER,
        label: "Host",
        appearance: defaultHostAppearance(),
        lifecycle: {},
        connections: [],
        preferredConnectionId: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    runtime.controllers.get(SERVER)?.updateSnapshot({ connectionStatus: "online", client });
    const session = useSessionStore.getState();
    session.initializeSession(SERVER, client, 1);
    session.updateSessionServerInfo(SERVER, {
      serverId: SERVER,
      hostname: "Host",
      version: "0.21.4",
      features: { workspaceMultiplicity: true, projectlessWorkspaces: true },
    });
    seedRuntimeWorkspaces(SERVER, new Map(workspaces.map((entry) => [entry.id, entry])));
    session.setHasHydratedWorkspaces(SERVER, true);
    useSidebarViewStore.setState({
      groupMode: "project",
      hostFilters: [SERVER],
      projectFilters: [],
    });
  });
}

function PhoneScreen({ children }: PropsWithChildren) {
  return (
    <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
      <ViewportProvider>
        <CompactViewportContext.Provider value>
          <WindowChromeProvider>
            <PortalProvider>{children}</PortalProvider>
          </WindowChromeProvider>
        </CompactViewportContext.Provider>
      </ViewportProvider>
    </SafeAreaInsetsContext.Provider>
  );
}

let root: Root | null = null;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(390, 844);
});

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
});

function rowElement(id: string): Element | null {
  return container.querySelector(`[data-testid="sidebar-workspace-row-${SERVER}:${id}"]`);
}

it("opens and closes without rendering the rows again, and shows a change made while closed", async () => {
  const workspaces = Array.from({ length: 6 }, (_, index) =>
    makeWorkspace(`ws-${index}`, `Chat ${index}`),
  );
  seedHost(workspaces);

  let setOpen!: (open: boolean) => void;
  function Sidebar() {
    const [open, updateOpen] = useState(true);
    setOpen = updateOpen;
    return (
      <SidebarModelProvider active={open} keyboardNavigationActive={false}>
        <RetainedPanelActivity active={open}>
          <View style={BOX}>
            <SidebarWorkspaceList />
          </View>
        </RetainedPanelActivity>
      </SidebarModelProvider>
    );
  }

  container = document.createElement("div");
  container.style.width = "390px";
  container.style.height = "700px";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <GestureHandlerRootView style={ROOT_STYLE}>
        <QueryClientProvider client={new QueryClient()}>
          <I18nextProvider i18n={i18n}>
            <CoreActionsProvider>
              <ToastProvider>
                <PhoneScreen>
                  <Sidebar />
                </PhoneScreen>
              </ToastProvider>
            </CoreActionsProvider>
          </I18nextProvider>
        </QueryClientProvider>
      </GestureHandlerRootView>,
    );
  });
  await expect.poll(() => rowElement("ws-5")).not.toBeNull();
  expect(rows.visited).toBeGreaterThan(0);

  rows.visited = 0;
  act(() => setOpen(false));
  act(() => setOpen(true));
  act(() => setOpen(false));
  expect(rows.visited).toBe(0);

  act(() => {
    seedSessionWorkspaces(
      SERVER,
      new Map([
        ...workspaces.slice(1).map((entry) => [entry.id, entry] as const),
        ["ws-1", makeWorkspace("ws-1", "Renamed while closed")] as const,
        ["ws-new", makeWorkspace("ws-new", "Made while closed")] as const,
      ]),
    );
  });
  act(() => setOpen(true));
  // In the frame the drawer opens, not some time later.
  expect(rowElement("ws-1")?.textContent).toContain("Renamed while closed");
  expect(rowElement("ws-0")).toBeNull();
  await expect.poll(() => rowElement("ws-new")).not.toBeNull();
});
