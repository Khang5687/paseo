import React, { useCallback, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { NeedsYouScreen } from "./needs-you-screen";

const CHATS = 10;

vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/plugins/needs-you-items", () => ({
  PluginNeedsYouItems: () => null,
  usePluginNeedsYouCount: () => 0,
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: vi.fn(),
  registerBeforeNavigateToWorkspaceListener: vi.fn(),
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
