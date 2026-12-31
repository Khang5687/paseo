import React, { useCallback, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NO_VISITS } from "@/navigation/visit-history/model";
import { useVisitStore } from "@/navigation/visit-history/store";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { NeedsYouScreen } from "./needs-you-screen";
import { getNeedsYouScroll, openNeedsYou, useNeedsYouLeftFor } from "./open";

const CHATS = 10;

vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("@/navigation/workspace-route-navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/navigation/workspace-route-navigation")>()),
  navigateToRootPage: vi.fn(),
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/plugins/needs-you-items", () => ({
  PluginNeedsYouItems: () => null,
  usePluginNeedsYouCount: () => 0,
}));
// Not `importActual`: this store and the navigation above import each other, and would wait forever.
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: vi.fn(),
  registerBeforeNavigateToWorkspaceListener: vi.fn(),
  useIsLastWorkspaceSelectionHydrated: () => true,
  useLastWorkspaceServerId: () => null,
}));
vi.mock("./watch-column", () => ({ WatchColumnShowButton: () => null }));
vi.mock("./send-every-chat", () => ({
  countAnswers: () => ({ total: 0, answered: 0 }),
  useAnswerFor: () => () => undefined,
}));
vi.mock("./use-needs-you", () => {
  const chats = Array.from({ length: 10 }, (_, index) => ({ key: `chat-${index}` }));
  const todos = [{ key: "todo", todo: {} }];
  return {
    useAnswerableChats: () => chats,
    useOwnerTodos: () => todos,
    useHeldQuestionChats: () => [],
  };
});
vi.mock("./owner-todos", () => ({ OwnerTodosSection: () => <div data-testid="todos" /> }));
vi.mock("./chat-cards", () => {
  function Part() {
    const until = performance.now() + 1;
    while (performance.now() < until);
    return <b />;
  }
  // As dear as a real one on a phone: 25 parts of a millisecond.
  const NeedsYouChatSection = React.memo(() => (
    <div data-testid="chat">
      {Array.from({ length: 25 }, (_, index) => (
        <Part key={index} />
      ))}
    </div>
  ));
  NeedsYouChatSection.displayName = "NeedsYouChatSection";
  return { ChatListNotice: () => null, NeedsYouFooter: () => null, NeedsYouChatSection };
});

/** Something else on the screen that never rests, like a reply that comes into the store. */
let news = 0;
function Busy() {
  const subscribe = useCallback((listener: () => void) => {
    const timer = setInterval(() => {
      news += 1;
      listener();
    }, 30);
    return () => clearInterval(timer);
  }, []);
  return <i>{useSyncExternalStore(subscribe, () => news)}</i>;
}

/** Every number of chats the page had, and whether the to-dos were under them. */
async function openPage(isPhone: boolean): Promise<{ chats: number; hasTodos: boolean }[]> {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  const host = document.createElement("div");
  document.body.append(host);
  const seen: { chats: number; hasTodos: boolean }[] = [];
  const observer = new MutationObserver(() => {
    const chats = host.querySelectorAll('[data-testid="chat"]').length;
    const hasTodos = host.querySelector('[data-testid="todos"]') !== null;
    if (chats !== seen.at(-1)?.chats) seen.push({ chats, hasTodos });
  });
  observer.observe(host, { childList: true, subtree: true });
  const root = createRoot(host);
  root.render(
    <CompactViewportContext.Provider value={isPhone}>
      <Busy />
      <NeedsYouScreen />
    </CompactViewportContext.Provider>,
  );
  await vi.waitFor(() => expect(seen.at(-1)?.chats).toBe(CHATS), { timeout: 2000, interval: 10 });
  observer.disconnect();
  root.unmount();
  host.remove();
  return seen;
}

it("opens on a phone with three chats, adds the rest while the app is busy, and the to-dos last", async () => {
  const seen = await openPage(true);
  expect(seen[0]).toEqual({ chats: 3, hasTodos: false });
  expect(seen.filter(({ hasTodos }) => hasTodos)).toEqual([{ chats: CHATS, hasTodos: true }]);
});

it("opens with everything on a wide screen", async () => {
  expect(await openPage(false)).toEqual([{ chats: CHATS, hasTodos: true }]);
});

it.each([true, false])("comes back to where he left it, on a phone: %s", async (isPhone) => {
  const host = document.createElement("div");
  host.style.cssText = "display: flex; height: 500px";
  document.body.append(host);
  const tall = document.createElement("style");
  tall.textContent = '[data-testid="chat"] { height: 300px }';
  document.head.append(tall);
  let root = createRoot(host);
  const show = async () => {
    root.unmount();
    root = createRoot(host);
    root.render(
      <CompactViewportContext.Provider value={isPhone}>
        <NeedsYouScreen />
      </CompactViewportContext.Provider>,
    );
    await vi.waitFor(() => expect(host.querySelector('[data-testid="todos"]')).not.toBeNull(), {
      timeout: 5000,
    });
    const chat = host.querySelector('[data-testid="chat"]');
    return chat!.parentElement!.parentElement!;
  };
  openNeedsYou();
  const list = await show();
  expect(list.scrollTop).toBe(0);
  list.scrollTop = 1400;
  await vi.waitFor(() => expect(getNeedsYouScroll()).toBe(1400));

  // Shown again, it forgets which chat it opened, so that chat does not lead back here for ever.
  useNeedsYouLeftFor.setState({ leftFor: "srv:ws" });
  expect((await show()).scrollTop).toBe(1400);
  expect(useNeedsYouLeftFor.getState().leftFor).toBeNull();
  // On the page itself the button does nothing, so the place stays the one he sees.
  useVisitStore.setState({ current: { kind: "needs-you" } });
  openNeedsYou();
  expect(getNeedsYouScroll()).toBe(1400);
  useVisitStore.setState(NO_VISITS);
  // The button on the project strip starts it at the top again.
  openNeedsYou();
  expect((await show()).scrollTop).toBe(0);
  root.unmount();
  host.remove();
  tall.remove();
});
