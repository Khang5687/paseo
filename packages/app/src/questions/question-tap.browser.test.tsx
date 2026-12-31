import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { View } from "react-native";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { ChatQuestionsProvider } from "./held-line";
import { useQuestionPanel } from "./question-panel";
import { useQuestionTap } from "./use-question-tap";

/** A tap on a question in a reply, as the browser draws the reply. */

const chat = { serverId: "tap-host", agentId: "tap-agent" };
const ask = (label: string, title: string, rest: Partial<AgentOpenQuestion> = {}) => ({
  id: label,
  label,
  title,
  body: "The rail shows one icon.",
  pick: "I make them round.",
  askedAt: "2026-12-20T00:00:00Z",
  ...rest,
});
const QUESTIONS = [
  ask("Q1", "Strip icons"),
  ask("Q2", "Name"),
  ask("Q4", "Later", { hold: { reason: "the demo", heldAt: "2026-12-21T00:00:00Z" } }),
];
const REPLY = [
  "Before I go on.",
  "",
  "❓ **Q1** - **Strip icons**: The rail shows one icon.",
  "➡️ My pick: I make them round.",
  "",
  "❓ **Q2** - **Name**: The rail shows [one icon](https://example.com/icon).",
  "",
  "➡️ My pick: I make them round.",
  "",
  "❓ **Q3** - **Closed long ago**",
  "",
  "❓ **Q4** - **Later**",
  "",
  "> ❓ **Q1** - Quoted again",
  "",
  "Goal: the strip.",
].join("\n");

const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();
const jump = () => {};
const opened = vi.fn();
let root: Root;
let container: HTMLDivElement;

function Panel() {
  const openAt = useCallback((questionId: string) => opened(questionId), []);
  useQuestionPanel({ ...chat, isInteractive: true, openAt });
  return null;
}

function Reply() {
  const tap = useQuestionTap(REPLY);
  return (
    <View ref={tap.ref} testID="reply">
      <MarkdownRenderer text={REPLY} />
    </View>
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  await preloadMarkdownParser();
  opened.mockClear();
  container = document.createElement("div");
  container.style.width = "340px";
  document.body.append(container);
  root = createRoot(container);
  const agent = { ...chat, id: chat.agentId, openQuestions: QUESTIONS } as unknown as Agent;
  useSessionStore.getState().initializeSession(chat.serverId, null);
  useSessionStore.getState().setAgents(chat.serverId, new Map([[chat.agentId, agent]]));
  flushSync(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastApiProvider api={toast}>
            <Panel />
            <ChatQuestionsProvider
              {...chat}
              jumpToQuestion={jump}
              heldLabels={null}
              elsewhere={null}
            >
              <Reply />
            </ChatQuestionsProvider>
          </ToastApiProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(container.textContent).toContain("Goal: the strip."));
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  flushSync(() => root.unmount());
  container.remove();
});

/** Where the words stand, `nth` counted from 0. */
function placeOf(words: string, nth = 0): { x: number; y: number } {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let left = nth;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.nodeValue?.indexOf(words) ?? -1;
    if (at < 0) continue;
    if (left > 0) {
      left -= 1;
      continue;
    }
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + words.length);
    const box = range.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }
  throw new Error(`"${words}" is not on the screen`);
}

async function click(words: string, { nth = 0, clickCount = 1 } = {}) {
  const box = container.getBoundingClientRect();
  const { x, y } = placeOf(words, nth);
  await userEvent.click(container, { position: { x: x - box.left, y: y - box.top }, clickCount });
}

/** Longer than the wait for a second click. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 400));

it.each([
  ["Strip icons", 0, "Q1"],
  // The next line of the same paragraph.
  ["I make them round", 0, "Q1"],
  ["Name", 0, "Q2"],
  ["I make them round", 1, "Q2"],
])("a click on an open question opens its card: %s, %i", async (words, nth, id) => {
  await click(words, { nth });
  await vi.waitFor(() => expect(opened).toHaveBeenCalledWith(id));
  await pause();
  expect(opened).toHaveBeenCalledOnce();
});

it.each(["Before I go on", "Closed long ago", "Later", "Quoted again", "Goal: the strip"])(
  "a click on words no open question holds does nothing: %s",
  async (words) => {
    await click(words);
    await pause();
    expect(opened).not.toHaveBeenCalled();
  },
);

it("a link in a question stays a link", async () => {
  container.addEventListener("click", (event) => event.preventDefault());
  await click("one icon", { nth: 1 });
  await pause();
  expect(opened).not.toHaveBeenCalled();
});

it("a double click selects the word and opens nothing", async () => {
  await click("Strip icons", { clickCount: 2 });
  await pause();
  expect(window.getSelection()?.toString().trim()).not.toBe("");
  expect(opened).not.toHaveBeenCalled();
});

it("a click that clears a selection opens nothing, and the next one does", async () => {
  await click("Strip icons", { clickCount: 2 });
  await click("Strip icons");
  await pause();
  expect(opened).not.toHaveBeenCalled();
  await click("Strip icons");
  await vi.waitFor(() => expect(opened).toHaveBeenCalledWith("Q1"));
});
