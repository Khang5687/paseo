import React, { act, type ReactNode } from "react";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  stringMatching,
} from "fast-check";
import { NavigationContext } from "expo-router/react-navigation";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { AddHostProvider } from "@/hosts/add-host";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import SettingsScreen from "@/screens/settings-screen";
import { dropSettingsEdit } from "@/settings-edits";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import {
  clearProjectSession,
  createFakeClient,
  PROJECT_ID,
  REPO_ROOT,
  seedProjectSession,
  SERVER_ID,
  setProjectHostStatus,
} from "@/test/project-settings-host";

const router = vi.hoisted(() => ({ opened: [] as unknown[] }));
const navigation = vi.hoisted(() => ({
  isFocused: () => true,
  addListener: () => () => {},
  dispatch: () => {},
  getParent: () => undefined,
  getState: () => ({ routes: [], index: 0 }),
}));

vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  useRouter: () => ({
    push: (route: unknown) => router.opened.push(route),
    replace: (route: unknown) => router.opened.push(route),
  }),
  useNavigation: () => navigation,
}));
vi.mock("expo-router/react-navigation", async (importActual) => ({
  ...(await importActual<typeof import("expo-router/react-navigation")>()),
  usePreventRemove: () => {},
}));

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const PROJECT_VIEW = { kind: "project", serverId: SERVER_ID, projectId: PROJECT_ID } as const;
const NOOP = () => {};

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient;
let fileVersion = 1;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  unmount();
  clearProjectSession();
  vi.restoreAllMocks();
});

function unmount(): void {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
}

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
          <AddHostProvider>{children}</AddHostProvider>
        </BottomSheetModalProvider>
      </PortalProvider>
    </KeyboardRoot>
  );
}

function AppProviders({ children }: { children: ReactNode }) {
  return (
    <NavigationContext.Provider value={navigation as never}>
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ScreenProviders>
            <SheetProviders>{children}</SheetProviders>
          </ScreenProviders>
        </I18nextProvider>
      </QueryClientProvider>
    </NavigationContext.Provider>
  );
}

async function openProjectPage(scripts: Record<string, { command: string }> = {}): Promise<void> {
  unmount();
  clearProjectSession();
  dropSettingsEdit(`project-config::${SERVER_ID}::${REPO_ROOT}`);
  router.opened.length = 0;
  const { client } = createFakeClient({
    readProjectConfigImpl: async () => ({
      ok: true,
      requestId: "req-1",
      repoRoot: REPO_ROOT,
      config: { scripts },
      revision: { mtimeMs: fileVersion, size: 2 },
    }),
  });
  seedProjectSession({ client });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  container.style.cssText = "width:100vw;height:100vh;display:flex;flex-direction:column;";
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <AppProviders>
        <SettingsScreen view={PROJECT_VIEW} onContentLayout={NOOP} />
      </AppProviders>,
    );
  });
  await expect.poll(readSetup).not.toBeNull();
}

function find<Element extends HTMLElement>(testID: string): Element | null {
  return document.querySelector<Element>(`[data-testid="${testID}"]`);
}

function readSetup(): string | null {
  return find<HTMLTextAreaElement>("worktree-setup-input")?.value ?? null;
}

async function typeSetup(text: string): Promise<void> {
  const input = find<HTMLTextAreaElement>("worktree-setup-input");
  if (!input) throw new Error("The setup box is not on screen");
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const MEANWHILE = {
  "opens another settings page": async () => {
    await act(async () => find("settings-section-appearance")?.click());
  },
  "opens another page of the host": async () => {
    await act(async () => find("settings-host-section-providers")?.click());
  },
  "loses the host for a moment": async () => {
    setProjectHostStatus("offline");
    await expect.poll(readSetup).toBeNull();
    setProjectHostStatus("online");
    await expect.poll(readSetup).not.toBeNull();
  },
  "gets a newer paseo.json from the host": async () => {
    fileVersion += 1;
    await act(() => queryClient.invalidateQueries({ queryKey: ["project-config"] }));
  },
} as const;

it("rule: what he types on a project page stays until he saves it or throws it away", async () => {
  await page.viewport(1200, 800);
  const confirm = vi.spyOn(window, "confirm");
  await assertProperty(
    asyncProperty(
      stringMatching(/^[a-z][a-z ]{0,20}$/),
      array(constantFrom(...(Object.keys(MEANWHILE) as (keyof typeof MEANWHILE)[])), {
        minLength: 1,
        maxLength: 4,
      }),
      async (typed, events) => {
        confirm.mockReset().mockReturnValue(false);
        await openProjectPage();
        await typeSetup(typed);

        for (const event of events) await MEANWHILE[event]();

        const triedToLeave = events.filter((event) => event.startsWith("opens")).length;
        expect(readSetup()).toBe(typed);
        expect(confirm).toHaveBeenCalledTimes(triedToLeave);
        expect(router.opened).toEqual([]);

        confirm.mockReturnValue(true);
        await MEANWHILE["opens another settings page"]();
        expect(router.opened).toHaveLength(1);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("rule: Save on a project page is on screen without scrolling, however long the page is", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(390, 820, 1440),
      integer({ min: 500, max: 1000 }),
      integer({ min: 0, max: 30 }),
      async (width, height, scriptCount) => {
        await page.viewport(width, height);
        await openProjectPage(
          Object.fromEntries(
            Array.from({ length: scriptCount }, (_, index) => [
              `script-${index}`,
              { command: "npm test" },
            ]),
          ),
        );
        const save = find("save-button")?.getBoundingClientRect();
        expect(save?.height ?? 0).toBeGreaterThan(0);
        expect(save?.top ?? -1).toBeGreaterThanOrEqual(0);
        expect(save?.bottom ?? Infinity).toBeLessThanOrEqual(window.innerHeight);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);
