/** @vitest-environment jsdom */
import type { AgentAddress } from "@getpaseo/protocol/addresses";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { renderHook } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  record as shape,
} from "fast-check";
import { isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { chatTitle, makeChat, seedChats } from "@/test/chat-family";
import { useDetachSubagent } from "./use-detach-subagent";

const SERVER_ID = "server-detach";
const screen = vi.hoisted(() => ({
  chat: "parent",
  answer: true,
  hostWorks: true,
  detached: [] as string[],
  errors: [] as string[],
  toast: null as unknown,
}));

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: async () => screen.answer }));
vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: ({ agentId }: AgentAddress) => {
    screen.chat = agentId;
  },
}));
vi.mock("@/contexts/toast-context", () => {
  const toast = {
    show: (content: unknown) => {
      screen.toast = content;
      return () => {
        screen.toast = null;
      };
    },
    error: (message: string) => screen.errors.push(message),
  };
  return { useToast: () => toast };
});

/** The Detach button of a subagent; resolves when the app is done with it. */
let pressDetach: (agentId: string) => Promise<void>;

beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.getState().initializeSession(SERVER_ID, {
    detachAgent: async (agentId: string) => {
      if (!screen.hostWorks) throw new Error("Host is offline");
      screen.detached.push(agentId);
    },
  } as unknown as DaemonClient);
  Object.assign(screen, {
    chat: "parent",
    answer: true,
    hostWorks: true,
    detached: [],
    errors: [],
  });
  screen.toast = null;
  const { result } = renderHook(() => useDetachSubagent());
  pressDetach = async (agentId) => {
    result.current({ serverId: SERVER_ID, agentId });
    await vi.advanceTimersByTimeAsync(0);
  };
});
afterEach(() => {
  vi.useRealTimers();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

function pressOpenOnToast(): void {
  if (!isValidElement(screen.toast)) throw new Error("No toast offers the chat");
  (screen.toast as ReactElement<{ onOpen: () => void }>).props.onOpen();
}

it("rule: Detach leaves him in the chat he is in, and offers the detached chat with one tap", async () => {
  await assertProperty(
    asyncProperty(
      array(
        shape({
          title: chatTitle,
          subagent: constantFrom("one", "two", "three"),
          answer: boolean(),
          hostWorks: boolean(),
          opens: boolean(),
        }),
        { minLength: 1, maxLength: 5 },
      ),
      async (presses) => {
        for (const { title, subagent, answer, hostWorks, opens } of presses) {
          seedChats(SERVER_ID, [
            makeChat({ serverId: SERVER_ID, id: subagent, title, parentAgentId: "parent" }),
          ]);
          Object.assign(screen, { chat: "parent", answer, hostWorks, detached: [], errors: [] });
          screen.toast = null;

          await pressDetach(subagent);

          const works = answer && hostWorks;
          expect({
            chat: screen.chat,
            detached: screen.detached,
            offered: screen.toast !== null,
            errors: screen.errors,
          }).toEqual({
            chat: "parent",
            detached: works ? [subagent] : [],
            offered: works,
            errors: answer && !hostWorks ? ["Host is offline"] : [],
          });
          if (works && opens) {
            pressOpenOnToast();
            expect({ chat: screen.chat, toast: screen.toast }).toEqual({
              chat: subagent,
              toast: null,
            });
          }
        }
      },
    ),
  );
});

it("stays in the parent chat after detaching a subagent", async () => {
  await pressDetach("helper");

  expect(screen.chat).toBe("parent");
  pressOpenOnToast();
  expect(screen.chat).toBe("helper");
});
