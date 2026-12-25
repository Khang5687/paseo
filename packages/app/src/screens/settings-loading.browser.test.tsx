import { act, useState, type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { router } from "expo-router";
import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { SettingsView } from "@/navigation/settings-navigation";
import { createLazySettingsScreen } from "@/screens/lazy-settings-screen";
import SettingsScreen from "@/screens/settings-screen";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";

vi.mock("expo-router/react-navigation", async (importActual) => ({
  ...(await importActual<typeof import("expo-router/react-navigation")>()),
  usePreventRemove: () => {},
}));

/** Pages of Settings with the title he knows them by, and where Back goes from there. */
const PAGES: { title: string; view: SettingsView; back: string }[] = [
  { title: "Settings", view: { kind: "root" }, back: "/new" },
  { title: "General", view: { kind: "section", section: "general" }, back: "/settings" },
  { title: "Appearance", view: { kind: "section", section: "appearance" }, back: "/settings" },
  { title: "Chat & panes", view: { kind: "section", section: "chat" }, back: "/settings" },
  {
    title: "Notifications",
    view: { kind: "section", section: "notifications" },
    back: "/settings",
  },
  { title: "Hosts", view: { kind: "clientHost", serverId: "srv" }, back: "/settings/hosts" },
  {
    title: "Workspaces",
    view: { kind: "host", serverId: "srv", section: "workspaces" },
    back: "/settings",
  },
  {
    title: "Projects",
    view: { kind: "project", serverId: "srv", projectId: "prj" },
    back: "/settings/hosts/srv/projects",
  },
  {
    title: "Providers",
    view: { kind: "provider", serverId: "srv", providerId: "codex" },
    back: "/settings/hosts/srv/providers",
  },
];

const NeverLoads = createLazySettingsScreen(() => new Promise(() => {}));
const NOOP = () => {};

/** The app has its look, but this page's own read of the saved settings never ends. */
function StillReading({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => {
    vi.spyOn(AsyncStorage, "getItem").mockReturnValue(new Promise(() => {}));
    return new QueryClient();
  });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const WAITS_FOR = {
  "the page itself": (view: SettingsView) => <NeverLoads view={view} />,
  "his saved settings": (view: SettingsView) => (
    <StillReading>
      <SettingsScreen view={view} onContentLayout={NOOP} />
    </StillReading>
  ),
} as const;

const wentTo: string[] = [];
beforeEach(() => {
  wentTo.length = 0;
  vi.spyOn(router, "canDismiss").mockReturnValue(false);
  for (const way of ["dismissTo", "replace"] as const) {
    vi.spyOn(router, way).mockImplementation((route) => void wentTo.push(String(route)));
  }
});
afterEach(() => {
  unmountFromApp();
  vi.restoreAllMocks();
});

function isOnScreen(element: Element | null | undefined): boolean {
  const box = element?.getBoundingClientRect();
  if (!box) return false;
  return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
}

it("shows Settings and Back at once on a phone", async () => {
  await page.viewport(390, 844);
  await mountInApp(<NeverLoads view={PAGES[0].view} />);
  await expect.element(page.getByText("Settings", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Back" })).toBeVisible();
});

it("rule: a settings page that is still loading already shows its title and Back", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...PAGES),
      constantFrom(...(Object.keys(WAITS_FOR) as (keyof typeof WAITS_FOR)[])),
      constantFrom(390, 820, 1440),
      integer({ min: 500, max: 1000 }),
      async ({ title, view, back }, waitsFor, width, height) => {
        wentTo.length = 0;
        vi.mocked(AsyncStorage.getItem).mockRestore?.();
        await page.viewport(width, height);
        await mountInApp(WAITS_FOR[waitsFor](view));
        await expect.poll(() => find("settings-screen-loading")).not.toBeNull();
        const shownTitle = [...document.querySelectorAll("div,span,h1")].find(
          (element) => element.childElementCount === 0 && element.textContent === title,
        );
        expect(isOnScreen(shownTitle)).toBe(true);
        const backButton = document.querySelector<HTMLElement>(
          '[role="button"][aria-label="Back"]',
        );
        expect(isOnScreen(backButton)).toBe(true);
        act(() => backButton?.click());
        expect(wentTo).toEqual([back]);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);
