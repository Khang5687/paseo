import React, { act, useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { array, assert as assertProperty, boolean, constantFrom, property } from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAndroidBack } from "@/components/picture-stage";
import { openChatFromCard, openNeedsYou } from "@/needs-you/open";
import { AndroidBackToLastPlace } from "./android-back";
import { VisitHistoryHost } from "./host";
import { NO_VISITS } from "./model";
import { useVisitStore } from "./store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The phone: the root stack with the chat screen under the pages, and who listens to Back. */
const { phone } = vi.hoisted(() => ({
  phone: {
    stack: [] as string[],
    /** New chat, when the app opened on it: every chat then lies over it. */
    under: [] as string[],
    sheet: false,
    left: false,
    /** Android's own order: the newest listener first, until one takes the press. */
    backs: [] as (() => boolean)[],
    listeners: new Set<() => void>(),
    show(next: { stack?: string[]; sheet?: boolean }) {
      Object.assign(phone, { sheet: false }, next);
      for (const listener of phone.listeners) listener();
    },
    subscribe(listener: () => void) {
      phone.listeners.add(listener);
      return () => phone.listeners.delete(listener);
    },
  },
}));
const CHATS: Record<string, { serverId: string; workspaceId: string }> = {
  "chat:a": { serverId: "srv", workspaceId: "a" },
  "chat:b": { serverId: "srv", workspaceId: "b" },
};
const usePage = () => useSyncExternalStore(phone.subscribe, () => phone.stack.at(-1)!);
const useSheet = () => useSyncExternalStore(phone.subscribe, () => phone.sheet);

vi.mock("@/components/ui/isolated-bottom-sheet-modal/back-press", () => ({
  leaveApp: () => {
    phone.left = true;
  },
  systemBackPress: {
    subscribe: (listener: () => boolean) => {
      phone.backs.push(listener);
      return () => {
        phone.backs = phone.backs.filter((entry) => entry !== listener);
      };
    },
  },
}));
vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  useGlobalSearchParams: () => ({}),
  usePathname: () => usePage(),
}));
vi.mock("@/navigation/workspace-route-navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/navigation/workspace-route-navigation")>()),
  navigateToRootPage: (_name: string, route: string) => {
    const at = phone.stack.indexOf(route);
    phone.show({ stack: at < 0 ? [...phone.stack, route] : phone.stack.slice(0, at + 1) });
  },
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  registerBeforeNavigateToWorkspaceListener: () => () => {},
  navigateToWorkspace: ({ workspaceId }: { workspaceId: string }) =>
    phone.show({ stack: [...phone.under, `chat:${workspaceId}`] }),
  useActiveWorkspaceSelection: () => CHATS[usePage()] ?? null,
}));
// Every chat is on its host.
vi.mock("@/stores/session-store-hooks/selectors", async (importActual) => ({
  ...(await importActual<typeof import("@/stores/session-store-hooks/selectors")>()),
  selectWorkspace: () => ({ archivingAt: null }),
}));

/** The navigator listens to Back too, from the app's first effects on, and pops a page. */
function popPage(): boolean {
  if (phone.stack.length === 1) return false;
  phone.show({ stack: phone.stack.slice(0, -1) });
  return true;
}
function Navigator({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    phone.backs.push(popPage);
    return () => {
      phone.backs = phone.backs.filter((entry) => entry !== popPage);
    };
  }, []);
  return children;
}
function Sheet() {
  useAndroidBack(useSheet(), () => phone.show({ sheet: false }));
  return null;
}

let unmount = () => {};
function start({ onNewChat = false } = {}) {
  const root = createRoot(document.createElement("div"));
  phone.under = onNewChat ? ["/new"] : [];
  phone.stack = [...phone.under, "chat:a"];
  phone.sheet = false;
  phone.left = false;
  useVisitStore.setState(NO_VISITS);
  act(() =>
    root.render(
      <Navigator>
        <AndroidBackToLastPlace />
        <Sheet />
        <VisitHistoryHost />
      </Navigator>,
    ),
  );
  unmount = () => act(() => root.unmount());
}

function pressBack() {
  act(() => {
    if (!phone.backs.toReversed().some((listener) => listener())) phone.left = true;
  });
}
const here = () => (phone.left ? "out" : phone.stack.at(-1)!);

const push = (page: string) => {
  if (phone.stack.at(-1) !== page) phone.show({ stack: [...phone.stack, page] });
};
const STEPS = {
  "pick chat a": () => phone.show({ stack: [...phone.under, "chat:a"] }),
  "pick chat b": () => phone.show({ stack: [...phone.under, "chat:b"] }),
  "open Needs you": openNeedsYou,
  "open a card's chat": () => {
    if (here() === "/needs-you") openChatFromCard(CHATS["chat:b"]!);
  },
  "open the Board": () => push("/board"),
  "open Settings": () => push("/settings"),
  "open New chat": () => push("/new"),
  "open a sheet": () => phone.show({ sheet: true }),
};
type Step = keyof typeof STEPS;
const PASSED_OVER = new Set(["/settings", "/new"]);
const step = constantFrom<Step>(...(Object.keys(STEPS) as Step[]));
const walk = array(step, { maxLength: 8 });

beforeEach(() => start());
afterEach(() => unmount());

function restart(onNewChat: boolean) {
  unmount();
  start({ onNewChat });
}

it("rule: Back closes a sheet, else shows the place before this one, else leaves the app", () => {
  assertProperty(
    property(walk, boolean(), (steps, onNewChat) => {
      restart(onNewChat);
      const places = [here()];
      for (const name of steps) {
        act(STEPS[name]);
        if (!PASSED_OVER.has(here())) places.push(here());
      }
      const page = here();
      let before = places.findLast((place) => place !== page) ?? "out";
      if (PASSED_OVER.has(page)) before = phone.stack.at(-2)!;
      const { sheet } = phone;
      pressBack();
      expect(here()).toBe(sheet ? page : before);
      expect(phone.sheet).toBe(false);
    }),
    { numRuns: 300 },
  );
});

it("rule: Back leaves the app after a few presses, also when he pressed Back on the way", () => {
  const steps = array(constantFrom<Step | "Back">("Back", ...(Object.keys(STEPS) as Step[])), {
    maxLength: 12,
  });
  assertProperty(
    property(steps, boolean(), (names, onNewChat) => {
      restart(onNewChat);
      for (const name of names) {
        if (phone.left) break;
        if (name === "Back") pressBack();
        else act(STEPS[name]);
      }
      // One press for each page and sheet he opened, and one for the way out.
      for (let press = 0; press < names.length + 2; press += 1) if (!phone.left) pressBack();
      expect(here()).toBe("out");
    }),
    { numRuns: 300 },
  );
});

/** Every page Back shows, up to the one that leaves the app. */
function backOut(...steps: Step[]): string[] {
  for (const name of steps) act(STEPS[name]);
  const seen: string[] = [];
  while (!phone.left && seen.length < 10) {
    pressBack();
    seen.push(here());
  }
  return seen;
}

it("leaves the app from the first chat, not to the New chat page under it", () => {
  restart(true);
  expect(backOut()).toEqual(["out"]);
});

it("goes from a chat to the chat before it", () => {
  expect(backOut("pick chat b")).toEqual(["chat:a", "out"]);
});

it("goes from a card's chat to Needs you, the chat before that, and out", () => {
  expect(backOut("open Needs you", "open a card's chat")).toEqual(["/needs-you", "chat:a", "out"]);
});

it("goes from the Board's chat to the Board, after the sheet over the chat", () => {
  expect(backOut("open the Board", "pick chat b", "open a sheet")).toEqual([
    "chat:b",
    "/board",
    "chat:a",
    "out",
  ]);
});

it("does not go round between Settings and the chat under it", () => {
  expect(backOut("open Settings")).toEqual(["chat:a", "out"]);
});
