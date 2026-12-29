import React, { useCallback, useState, useSyncExternalStore } from "react";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, Text, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cdp } from "vitest/browser";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { pluginRegistry } from "@/plugins/registry";
import { PluginNeedsYouCounters } from "@/plugins/needs-you-items";
import type { InstalledPlugin } from "@/plugins/types";
import { useQuestionAnswerStore } from "@/questions/answer-store";
import { middleOf, pressAt, setTouch, toPage } from "@/test/press";
import { NeedsYouScreen } from "./needs-you-screen";

// Load translations so the buttons carry their real names.
void i18n;

vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/plugins/host-navigation", () => ({ usePluginHostNavigation: () => ({}) }));
vi.mock("./watch-column", () => ({ WatchColumnShowButton: () => null }));
vi.mock("./owner-todos", () => ({ OwnerTodosSection: () => null }));
// What a card shows of files, Markdown and permission boxes loads the whole composer.
vi.mock("@/agent-stream/view", () => ({ PermissionRequestCard: () => null }));
vi.mock("@/questions/answer-files", () => ({
  AttachFilesButton: () => null,
  AnswerFileList: () => null,
}));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div>{text}</div>,
}));
vi.mock("@/questions/send-answers", () => ({ sendQuestionAnswers: vi.fn() }));
vi.mock("./send-every-chat", async (importActual) => ({
  ...(await importActual<typeof import("./send-every-chat")>()),
  useSendEveryChat: () => ({ sending: false, send: vi.fn() }),
}));
vi.mock("@/components/hosts/hosts-away-line", () => ({ HostsAwayLine: () => null }));

const serverId = "omen";
const question = (id: string, body: string): AgentOpenQuestion => ({
  id,
  label: id,
  title: "Theme",
  body,
  pick: "blue",
  askedAt: "2026-12-20T00:00:00Z",
});
const chats = [
  {
    key: "omen:ws",
    serverId,
    workspaceId: "ws",
    projectId: null,
    projectName: null,
    title: "Alpha",
    waitingSince: null,
    // The first is longer, so the second's button comes up to where the first's was.
    questionGroups: [
      {
        agentId: "agent",
        questions: [question("Q1", "Long words. ".repeat(12)), question("Q2", "Which one?")],
      },
    ],
    permissions: [],
    waitingCommands: [],
  },
];
vi.mock("./use-needs-you", () => ({
  useAnswerableChats: () => chats,
  useOwnerTodos: () => [],
  useHeldQuestionChats: () => [],
  useChatListState: () => ({ whenEmpty: null, away: [] }),
}));

/** What the plugin's host does with a press, and how long it takes. */
const ROWS = [..."abcdefghij"];
let rows: readonly string[] = ROWS;
let sent: string[] = [];
let hostTakesMs = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function Row({ name }: { name: string }) {
  const [opened, setOpened] = useState(0);
  const send = useCallback(() => {
    sent.push(name);
    setTimeout(() => {
      rows = rows.filter((row) => row !== name);
      for (const listener of listeners) listener();
    }, hostTakesMs);
  }, [name]);
  const more = useCallback(() => setOpened((count) => count + 1), []);
  return (
    <View style={ROW}>
      <Pressable accessibilityRole="button" testID={`send-${name}`} onPress={send}>
        <Text>Send</Text>
      </Pressable>
      <Pressable accessibilityRole="button" testID={`more-${name}`} onPress={more}>
        <Text>{`More ${opened}`}</Text>
      </Pressable>
    </View>
  );
}
const ROW = { height: 60, gap: 8 };

/** One plugin item that draws all its cards itself, as the chat plugin does. */
function Sends() {
  return useSyncExternalStore(subscribe, () => rows).map((name) => <Row key={name} name={name} />);
}
const plugin = {
  id: "sends",
  serverId,
  lifetime: new AbortController(),
  locale: "en",
  i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
  queryClient: new QueryClient(),
  paseo: createPaseoApi(
    new DaemonClient({ url: "ws://127.0.0.1:1", clientId: "t", reconnect: { enabled: false } }),
  ),
  needsYouItems: [
    { id: "sends", title: "Sends", icon: "Blocks", useCount: () => 1, Component: Sends },
  ],
} as unknown as InstalledPlugin;
const plugins = [plugin];
const toast = { show: vi.fn(), error: vi.fn() } as unknown as ToastApi;

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  vi.stubGlobal("React", React);
  rows = ROWS;
  sent = [];
  hostTakesMs = 0;
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, folds: {}, focusedCard: null });
  vi.spyOn(pluginRegistry, "getSnapshot").mockReturnValue(plugins);
  vi.spyOn(pluginRegistry, "subscribe").mockImplementation(() => () => {});
  host = document.createElement("div");
  host.style.cssText = "display: flex; width: 360px; height: 560px";
  document.body.append(host);
  root = createRoot(host);
  root.render(
    <QueryClientProvider client={plugin.queryClient}>
      <SafeAreaProvider initialMetrics={METRICS}>
        <ToastApiProvider api={toast}>
          <PluginNeedsYouCounters />
          <NeedsYouScreen />
        </ToastApiProvider>
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(host.querySelector('[data-testid="send-j"]')).not.toBeNull());
  await setTouch(true);
});

afterEach(async () => {
  await setTouch(false);
  root.unmount();
  host.remove();
  vi.restoreAllMocks();
});

const METRICS = {
  frame: { x: 0, y: 0, width: 360, height: 560 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

const find = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const placeOf = (id: string) => middleOf(find(id)!);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const picked = () =>
  ["Q1", "Q2"].filter((id) => find(`open-question-${id}-answered`) !== null).join(" ");

const HANDS = ["touch", "mouse"] as const;

it.each(HANDS)("a quick second press on a pick answers one question (%s)", async (hand) => {
  const point = placeOf("open-question-Q1-pick");
  await pressAt(hand, point);
  await vi.waitFor(() => expect(picked()).toBe("Q1"));
  // The second question's button is under the finger now.
  const under = document.elementFromPoint(point.x, point.y)!;
  expect(under.closest("[data-testid]")!.getAttribute("data-testid")).toBe("open-question-Q2-pick");
  await pressAt(hand, point);
  await wait(100);
  expect(picked()).toBe("Q1");

  // A moment later the same place answers the second one.
  await wait(500);
  await pressAt(hand, point);
  await vi.waitFor(() => expect(picked()).toBe("Q1 Q2"));
});

it.each(HANDS)("a quick second press never reaches a plugin's next card (%s)", async (hand) => {
  for (const takes of [0, 250]) {
    hostTakesMs = takes;
    find("send-b")?.scrollIntoView({ block: "center" });
    await wait(50);
    const first = rows[0]!;
    const next = rows[1]!;
    const point = placeOf(`send-${first}`);
    sent = [];
    await pressAt(hand, point);
    await vi.waitFor(() => expect(find(`send-${first}`)).toBeNull());
    expect(placeOf(`send-${next}`)).toEqual(point);
    // He hammers on it: none of these is meant for the next card.
    for (let again = 0; again < 4; again += 1) {
      await pressAt(hand, point);
      await wait(150);
    }
    expect(sent).toEqual([first]);
    await wait(500);
  }
});

it.each(HANDS)("what stayed where it was works at once (%s)", async (hand) => {
  find("send-b")!.scrollIntoView({ block: "end" });
  await wait(50);
  // Another card above the one that left.
  await pressAt(hand, placeOf("send-b"));
  await vi.waitFor(() => expect(find("send-b")).toBeNull());
  await pressAt(hand, placeOf("send-a"));
  await vi.waitFor(() => expect(sent).toEqual(["b", "a"]));

  // The same button again and again, as a double tap.
  await wait(500);
  const more = placeOf("more-c");
  for (let again = 0; again < 3; again += 1) await pressAt(hand, more);
  await vi.waitFor(() => expect(find("more-c")!.textContent).toBe("More 3"));
});

it("a swipe from the place of a press scrolls at once, and the next press works", async () => {
  find("send-a")!.scrollIntoView({ block: "center" });
  const list =
    find("needs-you-screen")!.querySelector<HTMLElement>("[data-testid]")!.parentElement!
      .parentElement!;
  const point = placeOf("send-a");
  await pressAt("touch", point);
  await vi.waitFor(() => expect(find("send-a")).toBeNull());
  const before = list.scrollTop;
  await cdp().send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [toPage(point)],
  });
  for (let step = 1; step <= 8; step += 1) {
    await cdp().send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [toPage({ x: point.x, y: point.y + step * 10 })],
    });
    await wait(16);
  }
  // The finger rests before it lifts: a list that rolls on takes the next tap to stop.
  await wait(150);
  await cdp().send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  expect(list.scrollTop).toBeLessThan(before);
  await pressAt("touch", placeOf("send-b"));
  await vi.waitFor(() => expect(sent).toEqual(["a", "b"]));
});
