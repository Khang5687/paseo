import React, { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { array, assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { expect, it, vi } from "vitest";
import { BackToBoardPress } from "@/control-board/back-to-board-button";
import { VisitHistoryHost } from "@/navigation/visit-history/host";
import { NO_VISITS } from "@/navigation/visit-history/model";
import { useVisitStore } from "@/navigation/visit-history/store";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { BackToNeedsYouButton, BackToNeedsYouPress } from "./back-to-needs-you";
import { openChatFromCard, openNeedsYou, useForgetNeedsYouLeftFor } from "./open";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The root stack: the chat screen at the bottom, pages over it. Android's own Back pops one. */
const { phone } = vi.hoisted(() => ({
  phone: {
    stack: ["chat:x"] as string[],
    left: false,
    /** Android's own order: the newest listener first, until one takes the press. */
    backs: [] as (() => boolean)[],
    listeners: new Set<() => void>(),
    set(stack: string[]) {
      phone.stack = stack;
      for (const listener of phone.listeners) listener();
    },
    subscribe(listener: () => void) {
      phone.listeners.add(listener);
      return () => phone.listeners.delete(listener);
    },
  },
}));
const CHATS: Record<string, { serverId: string; workspaceId: string }> = {
  "chat:x": { serverId: "srv", workspaceId: "x" },
  "chat:a": { serverId: "srv", workspaceId: "a" },
  "chat:b": { serverId: "srv", workspaceId: "b" },
};
const usePage = () => useSyncExternalStore(phone.subscribe, () => phone.stack.at(-1)!);

vi.mock("@/components/ui/isolated-bottom-sheet-modal/back-press", () => ({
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
  navigateToRootPage: (_name: string, route: string) => phone.set([...phone.stack, route]),
}));
vi.mock("expo-router/react-navigation", async (importActual) => ({
  ...(await importActual<typeof import("expo-router/react-navigation")>()),
  useIsFocused: () => true,
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  registerBeforeNavigateToWorkspaceListener: () => () => {},
  navigateToWorkspace: ({ workspaceId }: { workspaceId: string }) =>
    phone.set([`chat:${workspaceId}`]),
  useActiveWorkspaceSelection: () => CHATS[usePage()] ?? null,
}));

function NeedsYouPage() {
  useForgetNeedsYouLeftFor();
  return null;
}

function Phone() {
  const page = usePage();
  const chat = CHATS[page];
  return (
    <CompactViewportContext.Provider value>
      <VisitHistoryHost />
      {chat ? (
        <React.Fragment key={page}>
          <BackToBoardPress {...chat} isFocused />
          <BackToNeedsYouPress {...chat} isFocused />
          <BackToNeedsYouButton {...chat} />
        </React.Fragment>
      ) : (
        <NeedsYouPage />
      )}
    </CompactViewportContext.Provider>
  );
}

function pressBack() {
  act(() => {
    if (phone.backs.toReversed().some((listener) => listener())) return;
    if (phone.stack.length === 1) phone.left = true;
    else phone.set(phone.stack.slice(0, -1));
  });
}

const STEPS = {
  "look at Needs you": () => openNeedsYou(),
  "open a card's chat": () => {
    if (phone.stack.at(-1) === "/needs-you") openChatFromCard(CHATS["chat:a"]!);
  },
  "pick that chat in the list": () => phone.set(["chat:a"]),
  "pick another chat": () => phone.set(["chat:b"]),
  Back: pressBack,
};
type Step = keyof typeof STEPS;

/** What each Back shows after `steps`, up to the one that leaves the app. */
async function backOut(steps: readonly Step[]): Promise<string[]> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  phone.stack = ["chat:x"];
  phone.left = false;
  useVisitStore.setState(NO_VISITS);
  act(() => root.render(<Phone />));
  for (const step of steps) if (!phone.left) act(STEPS[step]);
  const shown = () => {
    const key = host.querySelector('[data-testid="workspace-back-to-needs-you"]');
    return `${phone.stack.at(-1)}${key ? " with the key" : ""}`;
  };
  const seen = [phone.left ? "out" : shown()];
  while (!phone.left && seen.length < 8) {
    pressBack();
    seen.push(phone.left ? "out" : shown());
  }
  act(() => root.unmount());
  host.remove();
  return seen;
}

it("rule: Android's Back leaves the app after a few presses, wherever he has been", async () => {
  const steps = array(constantFrom<Step>(...(Object.keys(STEPS) as Step[])), { maxLength: 8 });
  await assertProperty(
    asyncProperty(steps, async (walk) => {
      expect((await backOut(walk)).at(-1)).toBe("out");
    }),
  );
});

it("goes from a card's chat to Needs you, the chat under it, and out", async () => {
  expect(await backOut(["look at Needs you", "open a card's chat"])).toEqual([
    "chat:a with the key",
    "/needs-you",
    "chat:a",
    "out",
  ]);
});

it("gives no key to a chat he picked in the list, on Needs you or after it", async () => {
  expect(await backOut(["look at Needs you", "pick that chat in the list"])).toEqual([
    "chat:a",
    "out",
  ]);
  expect(await backOut(["look at Needs you"])).toEqual(["/needs-you", "chat:x", "out"]);
});
