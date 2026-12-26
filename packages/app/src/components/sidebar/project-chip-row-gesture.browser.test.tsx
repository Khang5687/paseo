import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  pre,
  tuple,
} from "fast-check";
import React, { act, useEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PortalProvider } from "@gorhom/portal";
import { I18nextProvider } from "react-i18next";
import { Dimensions, View } from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
  ScrollView as GestureScrollView,
} from "react-native-gesture-handler";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeAll, beforeEach, describe, expect, it, test, vi } from "vitest";
import { cdp, page } from "vitest/browser";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { CoreActionsProvider } from "@/core-actions";
import { SidebarProjectChipRow } from "@/components/sidebar/project-strip";
import { SidebarModelProvider } from "@/components/sidebar/workspaces/model";
import { ToastProvider } from "@/contexts/toast-context";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import {
  useCloseAgentListGesture,
  usePanelAwareHorizontalScrollGesture,
} from "@/mobile-panels/gestures";
import {
  MobilePanelsProvider,
  useMobilePanelGestureRefs,
  useMobilePanelsRuntime,
} from "@/mobile-panels/provider";
import { getHostRuntimeStore, type HostRuntimeController } from "@/runtime/host-runtime";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { seedRuntimeWorkspaces } from "@/test/seed-session";
import type { HostProfile } from "@/types/host-connection";
import { WindowChromeProvider } from "@/utils/desktop-window";

// The phone sidebar's chip row on its native gesture path. Metro gives the phone
// ui/scroll-view.native; Vite would pick the web file, whose browser scrolling needs no gesture.
vi.mock(
  "@/components/ui/scroll-view",
  async () => await import("@/components/ui/scroll-view.native"),
);

// The native scroll view imports the mobile panels, whose provider imports the switch cover, whose
// stores reach the mocked scroll view again: the mock above would wait on itself. The web provider
// renders no switch cover, so this test never uses it. The other two are what the sidebar imports.
vi.mock("@/mobile-panels/switch-cover", () => ({
  WorkspaceSwitchProvider: ({ children }: { children: ReactNode }) => children,
  useRunAfterWorkspaceSwitch: () => (work: () => void) => {
    work();
    return () => undefined;
  },
  useSwitchDestination: () => null,
}));

// The sidebar's swipe-to-close pan takes touch pointers only, on a device with a touch screen.
vi.mock("@/hooks/pointer-capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/pointer-capabilities")>()),
  usePointerCapabilities: () => ({ finePointer: false, touchScreen: true }),
}));

const SERVER_ID = "srv-chip-row-gesture";
const PROJECT_IDS = ["prj-paseo", "prj-fretz", "prj-bible"];
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const initialPanelState = usePanelStore.getState();

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let touchActionStyle: HTMLStyleElement | null = null;

// A phone-width window. React Native reads the new size a little later, and a size change after
// the mount snaps the panels back to the agent.
beforeAll(async () => {
  await page.viewport(390, 844);
  await vi.waitFor(() => expect(Dimensions.get("window").width).toBe(390));
});

beforeEach(() => {
  // App sources compile against the classic JSX runtime, which expects React on the global.
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  touchActionStyle?.remove();
  root = null;
  host = null;
  touchActionStyle = null;
  act(() => {
    (
      getHostRuntimeStore() as unknown as { setHostsAndSync: (hosts: HostProfile[]) => void }
    ).setHostsAndSync([]);
    useSessionStore.getState().clearSession(SERVER_ID);
    useSidebarOrderStore.setState({ projectOrder: [] });
    useSidebarViewStore.setState({ hostFilters: [], projectFilters: [], groupMode: "project" });
  });
  usePanelStore.setState(initialPanelState, true);
});

function makeWorkspace(projectId: string): WorkspaceDescriptor {
  const name = projectId.replace("prj-", "");
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: `ws-${name}`,
    projectId,
    projectDisplayName: name,
    projectRootPath: `/repo/${name}`,
    workspaceDirectory: `/repo/${name}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function seedProjects(): void {
  const now = "2026-12-11T00:00:00.000Z";
  const hostProfile: HostProfile = {
    serverId: SERVER_ID,
    label: "Local",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: now,
    updatedAt: now,
  };
  const fakeClient = {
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
    setHostsAndSync: (hosts: HostProfile[]) => void;
    controllers: Map<string, HostRuntimeController>;
  };
  act(() => {
    runtime.setHostsAndSync([hostProfile]);
    const controller = runtime.controllers.get(SERVER_ID) as unknown as {
      updateSnapshot: (patch: Record<string, unknown>) => void;
    };
    controller?.updateSnapshot({ connectionStatus: "online", client: fakeClient });
    useSessionStore.getState().initializeSession(SERVER_ID, fakeClient, 1);
    const workspaces = PROJECT_IDS.map(makeWorkspace);
    seedRuntimeWorkspaces(SERVER_ID, new Map(workspaces.map((entry) => [entry.id, entry])));
    useSessionStore.getState().setHasHydratedWorkspaces(SERVER_ID, true);
    useSidebarOrderStore.setState({ projectOrder: PROJECT_IDS });
    useSidebarViewStore.setState({
      groupMode: "project",
      hostFilters: [SERVER_ID],
      projectFilters: [],
    });
  });
}

const FILL = { flex: 1 } as const;
const SIDEBAR_STYLE = { width: 390, height: 700 } as const;
const LIST_ROWS_STYLE = { height: 2000 } as const;
/** The sidebar's position when it is open: one full width left of the agent. */
const SIDEBAR_OPEN = -1;

let panels: ReturnType<typeof useMobilePanelsRuntime> | null = null;

function sidebarPosition(): number {
  if (!panels) throw new Error("the sidebar did not mount");
  return panels.readPosition();
}

/**
 * The phone sidebar's gesture tree: the overlay's swipe-to-close pan around the one vertical
 * list, which scrolls together with that pan (`SidebarListScroll`'s native container), and the
 * chip row leading the list.
 */
function PhoneSidebar() {
  panels = useMobilePanelsRuntime();
  const { gesture, gestureRef } = useCloseAgentListGesture(true);
  // The list relates to the close pan through its ref, which the pan's detector fills in when it
  // attaches. Mount the list after that, as the app's later renders of it do.
  const [listReady, setListReady] = useState(false);
  useEffect(() => setListReady(true), []);
  return (
    <GestureDetector gesture={gesture}>
      <View style={SIDEBAR_STYLE}>
        {listReady ? (
          <GestureScrollView style={FILL} simultaneousHandlers={gestureRef}>
            <SidebarProjectChipRow />
            <View testID="sidebar-list-rows" style={LIST_ROWS_STYLE} />
          </GestureScrollView>
        ) : null}
      </View>
    </GestureDetector>
  );
}

function PhoneShellProviders({ children }: { children: ReactNode }) {
  return (
    <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
      <ViewportProvider>
        <CompactViewportContext.Provider value>
          <WindowChromeProvider>
            <PortalProvider>
              <SidebarModelProvider active keyboardNavigationActive={false}>
                <MobilePanelsProvider>{children}</MobilePanelsProvider>
              </SidebarModelProvider>
            </PortalProvider>
          </WindowChromeProvider>
        </CompactViewportContext.Provider>
      </ViewportProvider>
    </SafeAreaInsetsContext.Provider>
  );
}

function Providers({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <GestureHandlerRootView style={FILL}>
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <CoreActionsProvider>
            <ToastProvider>
              <PhoneShellProviders>{children}</PhoneShellProviders>
            </ToastProvider>
          </CoreActionsProvider>
        </I18nextProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}

async function mountOpenSidebar(): Promise<void> {
  seedProjects();
  // A phone pans scroll views on the UI thread and leaves the gesture handlers the touch stream.
  // The browser would pan them itself and cancel the stream, so it may not pan anything here.
  touchActionStyle = document.createElement("style");
  touchActionStyle.textContent = "[data-chip-row-gesture] * { touch-action: none !important; }";
  document.head.appendChild(touchActionStyle);
  host = document.createElement("div");
  host.dataset.chipRowGesture = "";
  host.style.cssText = "position: fixed; inset: 0;";
  document.body.appendChild(host);
  const created = createRoot(host);
  root = created;
  act(() =>
    created.render(
      <Providers>
        <PhoneSidebar />
      </Providers>,
    ),
  );
  await expect
    .poll(() => document.querySelector('[data-testid="sidebar-project-chip-scroll"]'))
    .not.toBeNull();
  await openSidebar();
}

async function openSidebar(): Promise<void> {
  // Outside act: wrapping this call in act left React's act queue open, and the next test's
  // render never flushed.
  usePanelStore.getState().showMobileAgentList();
  await expect.poll(sidebarPosition).toBe(SIDEBAR_OPEN);
}

function rectOf(testID: string): DOMRect {
  const element = document.querySelector(`[data-testid="${testID}"]`);
  if (!(element instanceof HTMLElement)) throw new Error(`${testID} did not render`);
  return element.getBoundingClientRect();
}

/** Converts a point in the test frame to the top page, which draws the frame scaled to fit. */
function toPage(x: number, y: number): { x: number; y: number } {
  const frame = window.frameElement?.getBoundingClientRect();
  const scale = frame ? frame.width / window.innerWidth : 1;
  return { x: x * scale, y: y * scale };
}

/**
 * One finger, real touch input, moved in small steps through `points`. Returns the sidebar's
 * position after every step.
 */
async function swipe(points: { x: number; y: number }[]): Promise<number[]> {
  const session = cdp();
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const touch = (type: "touchStart" | "touchMove", point: { x: number; y: number }) =>
    session.send("Input.dispatchTouchEvent", { type, touchPoints: [toPage(point.x, point.y)] });
  const positions: number[] = [];
  await touch("touchStart", points[0]);
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    const steps = 12;
    for (let step = 1; step <= steps; step += 1) {
      const progress = step / steps;
      await touch("touchMove", {
        x: from.x + (to.x - from.x) * progress,
        y: from.y + (to.y - from.y) * progress,
      });
      await new Promise((resolve) => setTimeout(resolve, 16));
      positions.push(sidebarPosition());
    }
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await new Promise((resolve) => setTimeout(resolve, 400));
  return positions;
}

test("rule: a finger that starts on the projects never moves the sidebar, wherever it goes", async () => {
  await mountOpenSidebar();
  const place = integer({ min: 20, max: 370 });
  await assertProperty(
    asyncProperty(
      constantFrom("sidebar-project-chip-line-top", "sidebar-project-chip-line-bottom"),
      place,
      array(tuple(place, integer({ min: 0, max: 300 })), { minLength: 1, maxLength: 2 }),
      async (line, x, path) => {
        await openSidebar();
        const { top, height, left, right } = rectOf(line);
        const y = top + height / 2;
        // On a chip: past the last one there is only the sidebar.
        const startX = Math.max(left + 5, Math.min(x, right - 5));
        // A finger that stays where it is taps the chip, and a tap closes the sidebar.
        pre(path.some(([toX, down]) => Math.hypot(toX - startX, down) >= 60));
        const positions = await swipe([
          { x: startX, y },
          ...path.map(([toX, down]) => ({ x: toX, y: y + down })),
        ]);
        expect(positions.filter((position) => position !== SIDEBAR_OPEN)).toEqual([]);
        expect(usePanelStore.getState().mobilePanel.target).toBe("agent-list");
      },
    ),
    { numRuns: 8 },
  );
}, 60_000);

// Only Android needs these settings: its list takes the touch later than the row, and
// `disallowInterruption` alone keeps the row's touch then. In a browser the list gives up by
// itself, so no swipe above can show that the setting is gone.
it("keeps the touch of a row that scrolls sideways, also when the list wants it", () => {
  let settings: Record<string, unknown> = {};
  let panelGestures: unknown;
  function Probe() {
    panelGestures = useMobilePanelGestureRefs();
    settings = usePanelAwareHorizontalScrollGesture().config;
    return null;
  }
  host = document.createElement("div");
  const created = createRoot(host);
  root = created;
  act(() =>
    created.render(
      <Providers>
        <Probe />
      </Providers>,
    ),
  );
  expect(panelGestures).toHaveLength(3);
  expect(settings).toMatchObject({
    blocksHandlers: panelGestures,
    disallowInterruption: true,
    shouldCancelWhenOutside: false,
  });
});

describe("phone sidebar chip row", () => {
  // On Android the list's scroller takes the touch as soon as the finger drifts down. Before the
  // fix, taking it cancelled the chip row's scroller, and the swipe-to-close pan that had been
  // waiting on the row moved the sidebar with the finger (2026-12-11, after the sidebar became one
  // scroller). Here the list's scroller takes the touch on the first move, in any direction.
  it("keeps the sidebar still for a sideways drag on the chips while the list takes the touch", async () => {
    await mountOpenSidebar();
    const row = rectOf("sidebar-project-chip-row");
    // On a chip of the bottom row: the gap between the two rows is not a chip.
    const bottom = rectOf("sidebar-project-chip-line-bottom");
    const y = bottom.top + bottom.height / 2;

    const positions = await swipe([
      { x: row.right - 20, y },
      { x: row.left + 20, y },
    ]);

    expect(positions.filter((position) => position !== SIDEBAR_OPEN)).toEqual([]);
    expect(usePanelStore.getState().mobilePanel.target).toBe("agent-list");
  });

  it("lays the chips out in two rows inside one sideways scroll view", async () => {
    await mountOpenSidebar();
    const scroll = document.querySelector('[data-testid="sidebar-project-chip-scroll"]')!;
    const top = scroll.querySelector<HTMLElement>('[data-testid="sidebar-project-chip-line-top"]');
    const bottom = scroll.querySelector<HTMLElement>(
      '[data-testid="sidebar-project-chip-line-bottom"]',
    );
    expect(top).not.toBeNull();
    expect(bottom).not.toBeNull();
    expect(bottom!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      top!.getBoundingClientRect().bottom,
    );
    // Dealt a column at a time: Needs you leads the top row, All the bottom row.
    expect(top!.querySelector('[data-testid="sidebar-project-chip-needs-you"]')).not.toBeNull();
    expect(bottom!.querySelector('[data-testid="sidebar-project-chip-all"]')).not.toBeNull();
  });

  it("still closes the sidebar for a sideways swipe that starts on the list", async () => {
    await mountOpenSidebar();
    const rows = rectOf("sidebar-list-rows");
    const y = rows.top + 120;

    await swipe([
      { x: rows.right - 20, y },
      { x: rows.left + 20, y },
    ]);

    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
  });
});
