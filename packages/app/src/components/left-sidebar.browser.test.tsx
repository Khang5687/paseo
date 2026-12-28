import { QueryClient } from "@tanstack/react-query";
import React from "react";
import { createRoot } from "react-dom/client";
import { Dimensions } from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
  FLOATING_CAPSULE_PITCH,
  FLOATING_CONTROL_SIZE,
  FLOATING_GAP,
  FLOATING_RAIL,
} from "@/components/ui/floating-control";
import {
  createNativePointerCapabilitiesSource,
  PointerCapabilitiesProvider,
  type PointerCapabilitiesSource,
} from "@/hooks/pointer-capabilities";
import { APP_SETTINGS_QUERY_KEY, DEFAULT_APP_SETTINGS } from "@/hooks/use-settings/storage";
import { defaultHostAppearance } from "@/hosts/appearance";
import { installTestPlugins } from "@/plugins/testing";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { LeadingShellFixture } from "@/shell-layout/testing";
import type { ShellIntent } from "@/shell-layout/types";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import type { HostProfile } from "@/types/host-connection";

// App sources compile against the classic JSX runtime, which expects React on the global.
vi.stubGlobal("React", React);

const SERVER_ID = "row-inset-host";
const WORKSPACE_ID = "ws-selected";
const ROW = `[data-testid="sidebar-workspace-row-${SERVER_ID}:${WORKSPACE_ID}"]`;
const ROW_FILL = { flex: 1, flexDirection: "row" } as const;

const WORKSPACE: WorkspaceDescriptor = {
  id: WORKSPACE_ID,
  projectId: "row-inset-project",
  projectDisplayName: "Paseo",
  projectRootPath: "/repo/paseo",
  workspaceDirectory: "/repo/paseo",
  projectKind: "git",
  workspaceKind: "local_checkout",
  name: "Selected workspace",
  status: "done",
  statusEnteredAt: null,
  createdAt: null,
  lastUserMessageAt: null,
  archivingAt: null,
  diffStat: null,
  scripts: [],
  heartbeatCount: 0,
};

/** Two projects bring in the project rail, which takes its room from the sidebar's own column. */
const SECOND_PROJECT: WorkspaceDescriptor = {
  ...WORKSPACE,
  id: "ws-other",
  projectId: "row-inset-other",
  projectDisplayName: "Fretz",
  projectRootPath: "/repo/fretz",
  workspaceDirectory: "/repo/fretz",
  name: "Other workspace",
};

const HOST: HostProfile = {
  serverId: SERVER_ID,
  label: SERVER_ID,
  appearance: defaultHostAppearance(),
  lifecycle: {},
  connections: [],
  preferredConnectionId: null,
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
};

const INTENT: ShellIntent = {
  chromeEnabled: true,
  focusMode: false,
  leadingWantedDocked: true,
  leadingPreferredWidth: 320,
  trailingWantedOpen: false,
  trailingPreferredWidth: 320,
  trailingMinWidth: 240,
  centerMinWidth: 0,
  activeOverlay: "none",
  floatingHeaderEligible: false,
  hasTopLeftWindowControls: false,
};

const TOUCH = createNativePointerCapabilitiesSource();
const POINTER_SNAP = { finePointer: true, touchScreen: false } as const;
const POINTER: PointerCapabilitiesSource = {
  getSnapshot: () => POINTER_SNAP,
  hasTouchPrimaryPointer: () => false,
  subscribe: () => () => {},
};
const DUO_INSETS: EdgeInsets = { top: 26, right: 0, bottom: 26, left: 0 };

const mounted: (() => void)[] = [];
const initialPanelState = usePanelStore.getState();

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  useSessionStore.setState({ sessions: {} });
  usePanelStore.setState(initialPanelState, true);
});

async function mountSidebar(input: {
  viewport: { width: number; height: number };
  intent: ShellIntent;
  pointer?: PointerCapabilitiesSource;
  safeArea?: EdgeInsets;
  /** Fork: the wide sidebar has Notes, Spend and Agent usage above its list, until he hides them. */
  hideShortcuts?: boolean;
  projectRail?: boolean;
}) {
  const { width, height } = input.viewport;
  await page.viewport(width, height);
  await expect.poll(() => Dimensions.get("window").width).toBe(width);

  const container = document.createElement("div");
  container.style.cssText = `display:flex;width:${width}px;height:${height}px`;
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (input.hideShortcuts) {
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
      ...DEFAULT_APP_SETTINGS,
      sidebarNavItems: ["notes", "spend", "agent-usage"].map((key) => ({ key, visible: false })),
    });
  }

  const restoreHosts = getHostRuntimeStore().seedLoadedHostsForTests([HOST]);
  useSessionStore.getState().initializeSession(SERVER_ID, null, 1);
  const workspaces = input.projectRail ? [WORKSPACE, SECOND_PROJECT] : [WORKSPACE];
  seedSessionWorkspaces(SERVER_ID, new Map(workspaces.map((item) => [item.id, item])));
  useSessionStore.getState().setHasHydratedWorkspaces(SERVER_ID, true);
  const fixture = (
    <LeadingShellFixture
      queryClient={queryClient}
      intent={input.intent}
      initialPathname={`/h/${SERVER_ID}/workspace/${WORKSPACE_ID}`}
      rootStyle={input.viewport}
      rowStyle={ROW_FILL}
      safeArea={input.safeArea}
    />
  );
  root.render(
    input.pointer ? (
      <PointerCapabilitiesProvider value={input.pointer}>{fixture}</PointerCapabilitiesProvider>
    ) : (
      fixture
    ),
  );
  mounted.push(() => {
    root.unmount();
    container.remove();
    queryClient.clear();
    restoreHosts();
  });

  await expect.poll(() => container.querySelector(ROW)?.getAttribute("aria-current")).toBe("page");
  return container;
}

/** The space the eye sees on each side of the selected row's highlight. */
function selectedRowInsets(container: HTMLElement) {
  const box = (selector: string) => container.querySelector(selector)?.getBoundingClientRect();
  const row = box(ROW)!;
  const sidebar = box('[data-testid="agent-list-panel"]')!;
  const line = box('[data-testid="dock-divider-right"]');
  return {
    left: row.left - sidebar.left,
    // The sidebar's line lies over its right edge, so it is what the highlight stops short of.
    right: (line?.left ?? sidebar.right) - row.right,
    sidebarWidth: sidebar.width,
    hasLine: line !== undefined,
  };
}

function glyphCenterX(container: HTMLElement, selector: string): number {
  const el = container.querySelector(selector);
  if (!el) throw new Error(`Missing element for ${selector}`);
  const glyph = el.querySelector("[data-icon], svg");
  if (!glyph) throw new Error(`Missing glyph inside ${selector}`);
  const rect = glyph.getBoundingClientRect();
  return (rect.left + rect.right) / 2;
}

describe("LeftSidebar footer glyph rails", () => {
  it.each([
    { label: "default width", width: 320, overflowExpected: false },
    { label: "minimum width", width: 200, overflowExpected: true },
  ])(
    "aligns first and last footer glyphs with top-bar outer rails at $label ($width pt)",
    async ({ width, overflowExpected }) => {
      const container = await mountSidebar({
        viewport: { width: 1280, height: 800 },
        intent: { ...INTENT, leadingPreferredWidth: width },
      });

      await expect
        .poll(() => container.querySelector('[data-testid="sidebar-add-project"]'))
        .not.toBeNull();
      await expect
        .poll(() => container.querySelector('[data-testid="sidebar-settings"]'))
        .not.toBeNull();
      // Fork: Board, not Settings, ends the line, at every width.
      expect(container.querySelector('[data-testid="sidebar-board"]')).not.toBeNull();

      const hasOverflow =
        container.querySelector('[data-testid="sidebar-footer-overflow"]') !== null;
      expect(hasOverflow).toBe(overflowExpected);

      const topLeading = glyphCenterX(container, '[data-testid="menu-button"]');
      const topTrailing = glyphCenterX(container, '[data-testid="sidebar-global-new-workspace"]');
      const footerLeading = glyphCenterX(container, '[data-testid="sidebar-add-project"]');
      const footerTrailing = glyphCenterX(container, '[data-testid="sidebar-board"]');

      expect(footerLeading).toBeCloseTo(topLeading, 1);
      expect(footerTrailing).toBeCloseTo(topTrailing, 1);
    },
  );

  it("keeps first and last footer glyphs on outer rails when plugin icons overflow", async () => {
    const plugin = "rail-overflow-plugins";
    const bundle = `(function(require) {
      const React = require("react");
      const ui = require("@getpaseo/plugin/client/ui");
      return { default(client) {
        const stops = ["one", "two", "three"].map((id) =>
          client.addSidebarFooterIcon({
            id,
            title: "Plugin " + id,
            Component() {
              return React.createElement(ui.SidebarFooterIcon, { icon: "Bell", onPress() {} });
            },
          }),
        );
        return () => { for (const stop of stops) stop(); };
      } };
    })`;
    const installed = installTestPlugins([{ id: plugin, clientBundle: bundle }], SERVER_ID);
    mounted.push(() => installed.clear());

    const container = await mountSidebar({
      viewport: { width: 1280, height: 800 },
      intent: { ...INTENT, leadingPreferredWidth: 200 },
    });

    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-footer-overflow"]'))
      .not.toBeNull();

    const topLeading = glyphCenterX(container, '[data-testid="menu-button"]');
    const topTrailing = glyphCenterX(container, '[data-testid="sidebar-global-new-workspace"]');
    const footerLeading = glyphCenterX(container, '[data-testid="sidebar-add-project"]');
    const footerTrailing = glyphCenterX(container, '[data-testid="sidebar-board"]');

    expect(footerLeading).toBeCloseTo(topLeading, 1);
    expect(footerTrailing).toBeCloseTo(topTrailing, 1);

    // Open the overflow menu and prove all three registered plugin icons actually loaded and overflowed.
    await page.getByTestId("sidebar-footer-overflow").click();
    await expect.element(page.getByTestId("sidebar-footer-overflow-menu")).toBeVisible();
    for (const id of ["one", "two", "three"]) {
      await expect.element(page.getByRole("menuitem", { name: `Plugin ${id}` })).toBeVisible();
    }
  });
});

describe("LeftSidebar footer fit", () => {
  const WIDTHS = [200, 212, 224, 232, 240, 260, 280, 300, 320, 340, 360, 380, 400, 420];

  it.each([
    { input: "touch", pointer: TOUCH, projectRail: true },
    { input: "touch", pointer: TOUCH, projectRail: false },
    { input: "mouse", pointer: POINTER, projectRail: true },
    { input: "mouse", pointer: POINTER, projectRail: false },
  ])(
    "keeps every footer button inside the sidebar ($input, project rail: $projectRail)",
    async ({ pointer, projectRail }) => {
      for (const width of WIDTHS) {
        const container = await mountSidebar({
          viewport: { width: 1180, height: 820 },
          intent: { ...INTENT, leadingPreferredWidth: width },
          pointer,
          projectRail,
        });
        const box = (testID: string) =>
          container.querySelector(`[data-testid="${testID}"]`)?.getBoundingClientRect();
        const at = `at ${width} pt`;

        const rail = box("sidebar-project-rail");
        expect(rail !== undefined, at).toBe(projectRail);
        const sidebar = box("agent-list-panel")!;
        expect(sidebar.width, at).toBeCloseTo(width, 1);
        const left = rail?.right ?? sidebar.left;
        const right = box("dock-divider-right")!.left;

        const line = container.querySelector('[data-testid="sidebar-footer-bottom-line"]')!;
        const buttons = [
          ...line.querySelectorAll('[role="button"], [data-testid$="-capsule"]'),
        ].map((el) => el.getBoundingClientRect());
        for (const button of buttons) {
          expect(button.left, at).toBeGreaterThanOrEqual(left - 0.5);
          expect(button.right, at).toBeLessThanOrEqual(right + 0.5);
        }
        // Nothing is squeezed either: each button keeps its whole box, clear of its neighbour.
        const capsules = [...line.querySelectorAll('[data-testid$="-capsule"]')].map((el) =>
          el.getBoundingClientRect(),
        );
        if (capsules.length === 2) {
          expect(capsules[1].left - capsules[0].right, at).toBeGreaterThanOrEqual(
            FLOATING_GAP - 0.5,
          );
        }
        for (const testID of ["sidebar-settings", "sidebar-board"]) {
          expect(box(testID)?.width, `${testID} ${at}`).toBeGreaterThanOrEqual(
            pointer === TOUCH ? FLOATING_CAPSULE_PITCH : 28,
          );
        }
        const everythingFits = box("sidebar-plugins") !== undefined;
        if (!everythingFits) expect(box("sidebar-footer-overflow"), at).toBeDefined();

        for (const unmount of mounted.splice(0)) unmount();
        useSessionStore.setState({ sessions: {} });
      }
    },
    30_000,
  );
});

describe("LeftSidebar selected row inset", () => {
  it.each([
    { width: 268, viewport: { width: 669, height: 951 } },
    { width: 318.67, viewport: { width: 951, height: 669 } },
  ])("is equal on both sides of a docked $width pt sidebar", async ({ width, viewport }) => {
    const container = await mountSidebar({
      viewport,
      intent: { ...INTENT, leadingPreferredWidth: width },
    });

    const insets = selectedRowInsets(container);
    expect(insets.hasLine).toBe(true);
    expect(insets.sidebarWidth).toBeCloseTo(width, 1);
    expect(insets.left).toBeCloseTo(8, 1);
    expect(insets.right).toBeCloseTo(8, 1);
  });

  it("is equal on both sides of an overlay sidebar, which draws no line", async () => {
    usePanelStore.getState().showMobileAgentList();
    const container = await mountSidebar({
      viewport: { width: 466, height: 678 },
      intent: { ...INTENT, leadingWantedDocked: false, activeOverlay: "leading" },
    });

    const insets = selectedRowInsets(container);
    expect(insets.hasLine).toBe(false);
    expect(insets.left).toBeCloseTo(8, 1);
    expect(insets.right).toBeCloseTo(8, 1);
  });
});

describe("LeftSidebar wide touch capsules", () => {
  /** Fork: under 1050pt a touch screen never docks the list; it slides over the chat instead. */
  const mountOpenOverChat = (input: {
    viewport: { width: number; height: number };
    width: number;
    hideShortcuts?: boolean;
  }) => {
    usePanelStore.getState().showMobileAgentList();
    return mountSidebar({
      viewport: input.viewport,
      intent: { ...INTENT, leadingPreferredWidth: input.width, activeOverlay: "leading" },
      pointer: TOUCH,
      safeArea: DUO_INSETS,
      hideShortcuts: input.hideShortcuts,
    });
  };
  const rect = (container: HTMLElement, testID: string) => {
    const el = container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
    if (!el) throw new Error(`Missing [data-testid="${testID}"]`);
    return el.getBoundingClientRect();
  };
  const installBellPlugin = (pluginId: string) => {
    const bundle = `(function(require) {
      const React = require("react");
      const ui = require("@getpaseo/plugin/client/ui");
      return { default(client) {
        const stop = client.addSidebarFooterIcon({
          id: "bell",
          title: "Plugin bell",
          Component() {
            return React.createElement(ui.SidebarFooterIcon, { icon: "Bell", onPress() {} });
          },
        });
        return () => { stop(); };
      } };
    })`;
    const installed = installTestPlugins([{ id: pluginId, clientBundle: bundle }], SERVER_ID);
    mounted.push(() => installed.clear());
  };

  it("renders 48pt top pills with 12pt clearance and two 48pt footer capsules on unfolded Duo portrait", async () => {
    const container = await mountOpenOverChat({
      viewport: { width: 669, height: 951 },
      width: 268,
      hideShortcuts: true,
    });

    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-footer-leading-capsule"]'))
      .not.toBeNull();

    const sidebar = rect(container, "agent-list-panel");
    const line = rect(container, "dock-divider-right");
    expect(sidebar.width).toBeCloseTo(268, 1);
    const topChrome = rect(container, "sidebar-top-chrome");
    const menuPill = rect(container, "sidebar-top-menu-pill");
    const topActions = rect(container, "sidebar-top-actions-capsule");
    const search = rect(container, "sidebar-search");
    const newWs = rect(container, "sidebar-global-new-workspace");
    const leadingCapsule = rect(container, "sidebar-footer-leading-capsule");
    const trailingCapsule = rect(container, "sidebar-footer-trailing-capsule");

    expect(menuPill.height).toBeCloseTo(FLOATING_CONTROL_SIZE, 1);
    expect(menuPill.width).toBeCloseTo(FLOATING_CONTROL_SIZE, 1);
    expect(menuPill.left - sidebar.left).toBeCloseTo(FLOATING_RAIL, 1);
    expect(topActions.height).toBeCloseTo(FLOATING_CONTROL_SIZE, 1);
    expect(line.left - topActions.right).toBeCloseTo(FLOATING_RAIL, 1);
    expect(topChrome.bottom - menuPill.bottom).toBeCloseTo(FLOATING_GAP, 1);
    expect(search.left + search.width / 2 - (newWs.left + newWs.width / 2)).toBeCloseTo(
      -FLOATING_CAPSULE_PITCH,
      1,
    );

    expect(leadingCapsule.height).toBeCloseTo(FLOATING_CONTROL_SIZE, 1);
    expect(trailingCapsule.height).toBeCloseTo(FLOATING_CONTROL_SIZE, 1);
    expect(leadingCapsule.left - sidebar.left).toBeCloseTo(FLOATING_RAIL, 1);
    expect(line.left - trailingCapsule.right).toBeCloseTo(FLOATING_RAIL, 1);
    expect(trailingCapsule.left - leadingCapsule.right).toBeGreaterThanOrEqual(FLOATING_GAP - 0.5);

    expect(container.querySelector('[data-testid="sidebar-top-scrim"]')).toBeNull();
    // At 268pt (267pt inner) with Usage row shown: Add project, Hosts, Caret, Settings, Board
    // inline. Board always keeps its place, so Schedules waits behind the caret.
    expect(
      container.querySelector(
        '[data-testid="sidebar-footer-leading-capsule"] [data-testid="sidebar-add-project"]',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-testid="sidebar-footer-leading-capsule"] [data-testid="sidebar-hosts-trigger"]',
      ),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-schedules"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-archived"]')).toBeNull();
    expect(
      container.querySelector(
        '[data-testid="sidebar-footer-trailing-capsule"] [data-testid="sidebar-footer-overflow"]',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-testid="sidebar-footer-trailing-capsule"] [data-testid="sidebar-settings"]',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-testid="sidebar-footer-trailing-capsule"] [data-testid="sidebar-board"]',
      ),
    ).not.toBeNull();
  });

  it("moves Schedules inline at Duo landscape (318.67pt) and overflows plugin icons into the menu", async () => {
    installBellPlugin("wide-touch-footer-plugins");

    const container = await mountOpenOverChat({
      viewport: { width: 951, height: 669 },
      width: 318.67,
    });

    await expect
      .poll(() =>
        container.querySelector(
          '[data-testid="sidebar-footer-leading-capsule"] [data-testid="sidebar-schedules"]',
        ),
      )
      .not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-archived"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-plugins"]')).toBeNull();

    await page.getByTestId("sidebar-footer-overflow").click();
    await expect.element(page.getByTestId("sidebar-footer-overflow-menu")).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Plugin bell" })).toBeVisible();
  });

  it("renders inline plugin footer icons as 40pt circular pill buttons when wide enough", async () => {
    installBellPlugin("wide-touch-inline-plugin");

    const container = await mountSidebar({
      viewport: { width: 1280, height: 800 },
      intent: { ...INTENT, leadingPreferredWidth: 460 },
      pointer: TOUCH,
      safeArea: DUO_INSETS,
    });

    const pluginSelector =
      '[data-testid="sidebar-footer-leading-capsule"] [aria-label="Plugin bell"]';
    await expect.poll(() => container.querySelector(pluginSelector)).not.toBeNull();
    const pluginBtn = container.querySelector<HTMLElement>(pluginSelector)!;
    const btnRect = pluginBtn.getBoundingClientRect();
    expect(btnRect.width).toBeCloseTo(FLOATING_CAPSULE_PITCH, 1);
    expect(btnRect.height).toBeCloseTo(FLOATING_CAPSULE_PITCH, 1);
    expect(Number.parseFloat(getComputedStyle(pluginBtn).borderRadius)).toBeGreaterThanOrEqual(
      FLOATING_CAPSULE_PITCH / 2,
    );
  });

  it("leaves pointer desktop docked sidebar on bare icons with no capsules", async () => {
    const container = await mountSidebar({
      viewport: { width: 1280, height: 800 },
      intent: { ...INTENT, leadingPreferredWidth: 320 },
      pointer: POINTER,
    });

    await expect
      .poll(() => container.querySelector('[data-testid="sidebar-add-project"]'))
      .not.toBeNull();

    expect(container.querySelector('[data-testid="sidebar-top-menu-pill"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-top-actions-capsule"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-footer-leading-capsule"]')).toBeNull();
    expect(container.querySelector('[data-testid="sidebar-footer-trailing-capsule"]')).toBeNull();
  });
});
