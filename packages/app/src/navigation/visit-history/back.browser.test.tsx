import { array, assert as assertProperty, constantFrom, property } from "fast-check";
import React, { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { VisitHistoryButtons } from "./buttons";
import { VisitHistoryHost } from "./host";
import { NO_VISITS } from "./model";
import { useVisitStore } from "./store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The router: the page on screen, and what a button asked for. A chat is `chat:<id>`. */
const { router } = vi.hoisted(() => ({
  router: {
    page: "/new",
    listeners: new Set<() => void>(),
    go(page: string) {
      router.page = page;
      for (const listener of router.listeners) listener();
    },
    subscribe(listener: () => void) {
      router.listeners.add(listener);
      return () => router.listeners.delete(listener);
    },
  },
}));

const usePage = () => useSyncExternalStore(router.subscribe, () => router.page);

vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  useGlobalSearchParams: () => ({}),
  usePathname: () => usePage(),
}));
vi.mock("@/navigation/workspace-route-navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/navigation/workspace-route-navigation")>()),
  navigateToRootPage: (_name: string, route: string) => router.go(route),
}));
const CHATS = vi.hoisted(() => ({
  a: { serverId: "srv", workspaceId: "a" },
  b: { serverId: "srv", workspaceId: "b" },
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  registerBeforeNavigateToWorkspaceListener: () => () => {},
  navigateToWorkspace: (chat: { workspaceId: string }) => router.go(`chat:${chat.workspaceId}`),
  useActiveWorkspaceSelection: () => {
    const page = usePage();
    if (page === "chat:a") return CHATS.a;
    return page === "chat:b" ? CHATS.b : null;
  },
}));
// Every chat is on its host.
vi.mock("@/stores/session-store-hooks/selectors", async (importActual) => ({
  ...(await importActual<typeof import("@/stores/session-store-hooks/selectors")>()),
  selectWorkspace: () => ({ archivingAt: null }),
}));

let root: Root | null = null;
let container: HTMLElement;

function show() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      <CompactViewportContext.Provider value={false}>
        <VisitHistoryHost />
        <VisitHistoryButtons />
      </CompactViewportContext.Provider>,
    ),
  );
}

function hide() {
  act(() => root?.unmount());
  root = null;
  container.remove();
}

const open = (page: string) => act(() => router.go(page));

function pressBack() {
  const back = container.querySelector<HTMLElement>('[data-testid="visit-history-back"]');
  act(() => back?.click());
}

beforeEach(() => {
  router.page = "/new";
  useVisitStore.setState(NO_VISITS);
  show();
});

afterEach(hide);

const PLACES = ["chat:a", "chat:b", "/needs-you", "/board"];
const PASSED_OVER = ["/new", "/notes", "/settings"];

it("rule: Back goes to the place he was in before this one, Needs you too", () => {
  assertProperty(
    property(
      array(constantFrom(...PLACES, ...PASSED_OVER), { minLength: 2, maxLength: 8 }),
      (pages) => {
        hide();
        router.page = "/new";
        useVisitStore.setState(NO_VISITS);
        show();
        for (const page of pages) open(page);
        const here = router.page;
        // The places in the order he opened them, the page he is on last.
        const places = pages.filter((page) => PLACES.includes(page));
        const before = places.findLast((page) => page !== here) ?? here;

        pressBack();
        expect(router.page).toBe(before);
      },
    ),
  );
});

it("goes back to Needs you from a chat opened there, and from there to the chat before it", () => {
  open("chat:a");
  open("/needs-you");
  open("chat:b");
  pressBack();
  expect(router.page).toBe("/needs-you");
  pressBack();
  expect(router.page).toBe("chat:a");
});
