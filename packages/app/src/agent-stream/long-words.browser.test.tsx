import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
  stringMatching,
  tuple,
} from "fast-check";
import { View } from "react-native";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AgentStreamView, type AgentStreamViewProps } from "@/agent-stream/view";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import type { StreamItem } from "@/types/stream";

void i18n;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;
const FILL = { flex: 1 };
const queryClient = new QueryClient();
const noToast: ToastApi = { show: () => () => {}, copied: () => {}, error: () => {} };
const focus = createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true });

beforeAll(async () => {
  await preloadMarkdownParser();
});

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const frames = async (count: number) => {
  for (let frame = 0; frame < count; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
};

let opened = 0;
async function openChat(reply: string, width: number) {
  const timestamp = new Date("2026-04-20T00:00:00.000Z");
  const items: StreamItem[] = [{ kind: "assistant_message", id: "a0", text: reply, timestamp }];
  opened += 1;
  const agentId = `agent-${opened}`;
  Object.assign(container.style, { display: "flex", width: `${width}px`, height: "520px" });
  const props: AgentStreamViewProps = {
    agentId,
    serverId: "host",
    context: { serverId: "host", id: agentId, status: "idle", cwd: "/repo" },
    streamItems: items,
    streamHead: [],
    pendingPermissions: new Map(),
    turnPresentation: {
      isActive: false,
      isCancelling: false,
      startedAt: null,
      turnId: null,
      isAwaitingMessages: false,
    },
    isAuthoritativeHistoryReady: true,
  };
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <PortalProvider>
          <CoreRegistriesProvider>
            <ToastApiProvider api={noToast}>
              <PaneFocusProvider value={focus}>
                <View style={FILL}>
                  <AgentStreamView {...props} key={agentId} />
                </View>
              </PaneFocusProvider>
            </ToastApiProvider>
          </CoreRegistriesProvider>
        </PortalProvider>
      </QueryClientProvider>,
    );
    await frames(4);
  });
}

/** Every line of the reply, except in a box that scrolls sideways by itself. */
function linesOfReply(): DOMRect[] {
  const chat = container.querySelector('[data-testid="agent-chat-scroll"]')!;
  const walker = document.createTreeWalker(chat, NodeFilter.SHOW_TEXT);
  const lines: DOMRect[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(node);
    lines.push(...range.getClientRects());
  }
  return lines;
}

function expectWithinChat() {
  const right = container
    .querySelector('[data-testid="agent-chat-scroll"]')!
    .getBoundingClientRect().right;
  const lines = linesOfReply();
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) expect(line.right).toBeLessThanOrEqual(right);
}

const PATH = "packages/app/src/components/markdown/fence/mermaid/runtime/";
const longWord = oneof(
  stringMatching(/^[a-f0-9]{40,400}$/),
  stringMatching(/^[A-Z_]{30,200}$/),
  integer({ min: 1, max: 6 }).map((times) => PATH.repeat(times)),
);
/** The kinds of text a reply is made of. */
const kinds = constantFrom(
  (word: string) => word,
  (word: string) => `The key is ${word} for now.`,
  (word: string) => `**${word}**`,
  (word: string) => `*${word}*`,
  (word: string) => `\`${word}\``,
  (word: string) => `[${word}](https://example.com/x)`,
  (word: string) => `## ${word}`,
  (word: string) => `- one\n  - ${word}`,
  (word: string) => `1. ${word}`,
  (word: string) => `- [ ] ${word}`,
  (word: string) => `> ${word}`,
);

it("rule: a word that is too long for the chat goes on below, never past the edge", async () => {
  await assertProperty(
    asyncProperty(
      array(tuple(kinds, longWord), { minLength: 1, maxLength: 4 }),
      integer({ min: 320, max: 1700 }),
      async (parts, width) => {
        await openChat(parts.map(([kind, word]) => kind(word)).join("\n\n"), width);
        expectWithinChat();
      },
    ),
    { numRuns: 25 },
  );
});

it("breaks a long hash on the phone", async () => {
  await openChat("8f14e45fceea167a5a36dedd4bea2543".repeat(4), 390);
  expectWithinChat();
});
