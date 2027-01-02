import AsyncStorage from "@react-native-async-storage/async-storage";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent } from "@testing-library/react";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Dimensions, View } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { SidebarNavRows, SidebarShortcutsSheet } from "@/components/sidebar/sidebar-nav-rows";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ToastProvider } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import { ShellLayoutProvider } from "@/shell-layout/provider";
import type { ShellIntent } from "@/shell-layout/types";
import { ZERO_SAFE_AREA_INSETS } from "@/shell-layout/viewport-model";
import { ViewportProvider } from "@/shell-layout/viewport-provider";

const WIDE_INTENT: ShellIntent = {
  chromeEnabled: true,
  focusMode: false,
  leadingWantedDocked: true,
  leadingPreferredWidth: 340,
  trailingWantedOpen: false,
  trailingPreferredWidth: 320,
  trailingMinWidth: 240,
  centerMinWidth: 0,
  activeOverlay: "none",
  floatingHeaderEligible: true,
  hasTopLeftWindowControls: false,
  leadingUsageItemShown: true,
  consumesWideTopInset: true,
  touchPrimaryPointer: false,
};

const SIDEBAR_STYLE = { width: 300 } as const;

function ShellProviders({ children }: { children: React.ReactNode }) {
  return (
    <CoreRegistriesProvider>
      <ToastProvider>
        <PortalProvider>
          <ViewportProvider>
            <ShellLayoutProvider intent={WIDE_INTENT} reconcileOverlayStore={false}>
              {children}
            </ShellLayoutProvider>
          </ViewportProvider>
        </PortalProvider>
      </ToastProvider>
    </CoreRegistriesProvider>
  );
}

function Harness({ queryClient }: { queryClient: QueryClient }) {
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <SafeAreaInsetsContext.Provider value={ZERO_SAFE_AREA_INSETS}>
          <ShellProviders>
            <View style={SIDEBAR_STYLE}>
              <SidebarNavRows />
              <SidebarShortcutsSheet />
            </View>
          </ShellProviders>
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

function rect(testID: string): DOMRect {
  return page.getByTestId(testID).element().getBoundingClientRect();
}

/** Notes and Spend, the wide shortcuts that need no host, side by side on one line. */
function sideBySide(): boolean {
  const notes = rect("sidebar-notes");
  const spend = rect("sidebar-spend");
  return spend.left > notes.right - 1 && Math.abs(spend.top - notes.top) < 1;
}

/** Spend under Notes, a full row each. */
function stacked(): boolean {
  const notes = rect("sidebar-notes");
  const spend = rect("sidebar-spend");
  return spend.top >= notes.bottom - 1 && Math.abs(spend.left - notes.left) < 1;
}

async function openMenu(): Promise<void> {
  fireEvent.contextMenu(page.getByTestId("sidebar-shortcuts").element(), {
    clientX: 40,
    clientY: 20,
  });
  await expect.element(page.getByTestId("sidebar-shortcuts-menu")).toBeVisible();
}

describe("wide sidebar shortcuts", () => {
  let root: Root;
  let container: HTMLDivElement;
  let queryClient: QueryClient;

  beforeEach(async () => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await AsyncStorage.clear();
    await page.viewport(1000, 700);
    await expect.poll(() => Dimensions.get("window").width).toBe(1000);
    container = document.createElement("div");
    container.style.cssText = "width:100%;height:100vh;position:relative;";
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient();
    await act(async () => {
      root.render(<Harness queryClient={queryClient} />);
    });
    await expect.element(page.getByTestId("sidebar-notes")).toBeVisible();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    queryClient.clear();
    await AsyncStorage.clear();
  });

  it("starts as one row of named icons", async () => {
    await expect.poll(sideBySide).toBe(true);
    // The name is the button's accessible name, not text on the sidebar.
    await expect.element(page.getByRole("button", { name: "Notes" })).toBeVisible();
    expect(page.getByTestId("sidebar-shortcuts").element().textContent).not.toContain("Notes");
  });

  it("switches to a list and back from the right-click menu", async () => {
    await openMenu();
    await page.getByTestId("sidebar-shortcuts-menu-list").click();
    await expect.poll(stacked).toBe(true);
    expect(page.getByTestId("sidebar-shortcuts").element().textContent).toContain("Notes");

    await openMenu();
    await page.getByTestId("sidebar-shortcuts-menu-icons").click();
    await expect.poll(sideBySide).toBe(true);
  });

  it("hides a shortcut from Choose shortcuts", async () => {
    await openMenu();
    await page.getByTestId("sidebar-shortcuts-menu-choose").click();
    await expect.element(page.getByTestId("sidebar-nav-buttons-sheet")).toBeVisible();
    await page.getByTestId("sidebar-nav-buttons-item-spend").click();
    await expect.element(page.getByTestId("sidebar-spend")).not.toBeInTheDocument();
    await expect.element(page.getByTestId("sidebar-notes")).toBeVisible();
  });
});
