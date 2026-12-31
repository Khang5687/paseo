import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  integer,
  nat,
  record as shape,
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

const lines = (count: number, name: string) =>
  Array.from({ length: count }, (_, line) => `${name} ${line + 1}`).join("\n");

interface Chat {
  before: number;
  lines: number;
  repliesAfter: number[];
}

const at = new Date("2026-04-20T00:00:00.000Z");
let opened = 0;
async function openChat({ before, lines: count, repliesAfter }: Chat, width: number) {
  await openItems(
    [
      { kind: "assistant_message", id: "a0", text: lines(before, "Old"), timestamp: at },
      { kind: "user_message", id: "u1", text: lines(count, "Line"), timestamp: at },
      ...repliesAfter.map((length, index): StreamItem => {
        return {
          kind: "assistant_message",
          id: `a${index + 1}`,
          text: lines(length, "New"),
          timestamp: at,
        };
      }),
    ],
    width,
  );
}

async function openItems(items: StreamItem[], width: number) {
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

const button = (name: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="button"]')].find(
    (candidate) => candidate.textContent === name,
  );
const messageTop = () =>
  container.querySelector('[data-testid="user-message"]')!.getBoundingClientRect().top;

async function press(name: string) {
  await act(async () => {
    button(name)!.click();
    await frames(4);
  });
}

const chats = shape({
  before: integer({ min: 1, max: 60 }),
  lines: integer({ min: 25, max: 200 }),
  // Most of all the case where his message is the last one: the chat follows its end.
  repliesAfter: array(nat({ max: 20 }), { maxLength: 2 }),
});

it("rule: Show more on his long message leaves the lines he was reading where they were", async () => {
  await assertProperty(
    asyncProperty(chats, integer({ min: 320, max: 1700 }), async (chat, width) => {
      await openChat(chat, width);
      // What he sees before he presses it.
      button("Show more")!.scrollIntoView({ block: "center" });
      await act(() => frames(2));
      const before = messageTop();
      await press("Show more");
      expect(button("Show less")).toBeDefined();
      expect(Math.abs(messageTop() - before)).toBeLessThanOrEqual(1);
    }),
    { numRuns: 25 },
  );
});

it("opens a 90 line message at the end of the chat on the line he was reading", async () => {
  await openChat({ before: 5, lines: 90, repliesAfter: [] }, 390);
  const before = messageTop();
  await press("Show more");
  expect(Math.abs(messageTop() - before)).toBeLessThanOrEqual(1);
});

it("rule: Show details on a failed turn leaves its reason and the button where they were", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 1, max: 60 }),
      integer({ min: 1, max: 200 }),
      integer({ min: 320, max: 1700 }),
      async (before, count, width) => {
        await openItems(
          [
            { kind: "assistant_message", id: "a0", text: lines(before, "Old"), timestamp: at },
            { kind: "user_message", id: "u1", text: "Go on", timestamp: at },
            {
              kind: "assistant_message",
              id: "a1",
              text: `[System Error] The service is busy\n\n${lines(count, "at request")}`,
              timestamp: at,
            },
          ],
          width,
        );
        expect(container.textContent).not.toContain("at request 1");
        const top = button("Show details")!.getBoundingClientRect().top;
        await press("Show details");
        expect(container.textContent).toContain(`at request ${count}`);
        expect(Math.abs(button("Hide details")!.getBoundingClientRect().top - top)).toBeLessThan(2);
      },
    ),
    { numRuns: 25 },
  );
});
