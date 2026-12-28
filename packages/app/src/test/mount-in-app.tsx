import React, { act, useEffect, useState, type ReactNode } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NavigationContext } from "expo-router/react-navigation";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { vi } from "vitest";
import { AppearanceProvider } from "@/appearance/provider";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { DragProvider } from "@/dnd";
import { AddHostProvider } from "@/hosts/add-host";
import { i18n } from "@/i18n/i18next";
import { HardwareKeyboardPresenceProvider, KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const TEST_NAVIGATION = {
  isFocused: () => true,
  addListener: () => () => {},
  dispatch: () => {},
  getParent: () => undefined,
  getState: () => ({ routes: [], index: 0 }),
};
const KEYBOARD = {
  attached: { getSnapshot: () => true, subscribe: () => () => {} },
  none: { getSnapshot: () => false, subscribe: () => () => {} },
};

interface MountOptions {
  navigation?: unknown;
  keyboard?: keyof typeof KEYBOARD;
  /** The app's own, for a page that hears from it that a computer is back. */
  queryClient?: QueryClient;
}

let mounted: { root: Root; container: HTMLDivElement; queryClient: QueryClient } | null = null;

function ScreenProviders({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
        <ViewportProvider>
          <CoreRegistriesProvider>{children}</CoreRegistriesProvider>
        </ViewportProvider>
      </SafeAreaInsetsContext.Provider>
    </ToastProvider>
  );
}

function SheetProviders({ children }: { children: ReactNode }) {
  return (
    <KeyboardRoot>
      <PortalProvider>
        <BottomSheetModalProvider>
          <AddHostProvider>
            <DragProvider>{children}</DragProvider>
          </AddHostProvider>
        </BottomSheetModalProvider>
      </PortalProvider>
    </KeyboardRoot>
  );
}

let shown = false;
let close = () => {};

function Page({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(true);
  useEffect(() => {
    close = () => setIsOpen(false);
  }, []);
  return isOpen ? children : null;
}

function Shown() {
  useEffect(() => {
    shown = true;
    return () => {
      shown = false;
    };
  }, []);
  return null;
}

/** The app holds its screens back until it has its look. */
function Appearance({ children }: { children: ReactNode }) {
  return (
    <AppearanceProvider>
      <Shown />
      <Page>{children}</Page>
    </AppearanceProvider>
  );
}

/**
 * Shows a page the way the app does, filling the window, once the app has its look. Replaces the
 * page shown before it.
 */
export async function mountInApp(
  page: ReactNode,
  options: MountOptions = {},
): Promise<QueryClient> {
  unmountFromApp();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  container.style.cssText = "width:100vw;height:100vh;display:flex;flex-direction:column;";
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted = { root, container, queryClient };
  act(() => {
    root.render(
      <NavigationContext.Provider value={(options.navigation ?? TEST_NAVIGATION) as never}>
        <HardwareKeyboardPresenceProvider value={KEYBOARD[options.keyboard ?? "none"]}>
          <QueryClientProvider client={queryClient}>
            <I18nextProvider i18n={i18n}>
              <ScreenProviders>
                <SheetProviders>
                  <Appearance>{page}</Appearance>
                </SheetProviders>
              </ScreenProviders>
            </I18nextProvider>
          </QueryClientProvider>
        </HardwareKeyboardPresenceProvider>
      </NavigationContext.Provider>,
    );
  });
  await vi.waitFor(() => {
    if (!shown) throw new Error("The page is not shown yet");
  });
  return queryClient;
}

/** He leaves the page; the app stays, with its notices. */
export function closePage(): void {
  act(() => close());
}

export function unmountFromApp(): void {
  if (!mounted) return;
  const { root, container, queryClient } = mounted;
  mounted = null;
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
}

export function find<Element extends HTMLElement>(testID: string): Element | null {
  return document.querySelector<Element>(`[data-testid="${testID}"]`);
}

export async function press(testID: string): Promise<void> {
  const target = find(testID);
  if (!target) throw new Error(`${testID} is not on screen`);
  await act(async () => target.click());
}

/** Replaces the text of a box, as typing over all of it does. */
export async function typeInto(
  input: HTMLInputElement | HTMLTextAreaElement | null,
  text: string,
): Promise<void> {
  if (!input) throw new Error("The box is not on screen");
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
