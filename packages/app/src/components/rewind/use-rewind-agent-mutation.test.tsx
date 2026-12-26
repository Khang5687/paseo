/** @vitest-environment jsdom */
import React, { act, type ReactNode } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { assert as assertProperty, asyncProperty, boolean, constantFrom } from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import {
  chatWork,
  makeChat,
  seedChats,
  seedProviderSubagents,
  workFields,
} from "@/test/chat-family";
import { seedSessionHosts } from "@/test/seed-session";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import { useRewindAgentMutation } from "./use-rewind-agent-mutation";
import type { RewindMode } from "./use-rewind-capabilities";

const SERVER_ID = "server-rewind";
const screen = vi.hoisted(() => ({
  events: [] as string[],
  answer: true,
}));

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: async (dialog: ConfirmDialogInput) => {
    screen.events.push(dialog.message);
    return screen.answer;
  },
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({
    show: () => () => {},
    error: (message: string) => screen.events.push(message),
  }),
}));

const queryClient = new QueryClient();
const client = {
  rewindAgent: async () => {
    screen.events.push("went back");
  },
} as unknown as DaemonClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function openChat() {
  return renderHook(
    () =>
      useRewindAgentMutation({
        serverId: SERVER_ID,
        agentId: "chat",
        messageId: "message",
        client,
        images: undefined,
        attachments: undefined,
      }),
    { wrapper },
  );
}

async function goBack(chat: ReturnType<typeof openChat>, mode: RewindMode): Promise<string[]> {
  screen.events = [];
  await act(() => chat.result.current.rewindAgent({ mode, rewoundText: "Fix login" }));
  return screen.events;
}

beforeEach(() => {
  seedSessionHosts([SERVER_ID]);
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, client);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: null,
    version: null,
    features: { timelineRewindOperations: true },
  });
});
afterEach(() => {
  seedSessionHosts([]);
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

it("rule: going back never stops work without asking first, and the question says all that goes away", async () => {
  const chat = openChat();
  await assertProperty(
    asyncProperty(
      chatWork,
      constantFrom<RewindMode>("conversation", "files", "both"),
      boolean(),
      async (work, mode, answer) => {
        seedChats(SERVER_ID, [makeChat({ serverId: SERVER_ID, id: "chat", ...workFields(work) })]);
        seedProviderSubagents(SERVER_ID, "chat", work);
        screen.answer = answer;

        const events = await goBack(chat, mode);

        // Putting files back leaves the provider running, and its background jobs with it.
        const jobs = mode === "files" ? 0 : work.jobs;
        if (!work.working && jobs === 0) {
          expect(events).toEqual(["went back"]);
          return;
        }
        const [question, ...after] = events;
        expect(after).toEqual(answer ? ["went back"] : []);
        expect({
          agent: question!.includes("stops the agent"),
          jobs: Number(/(\d+) background job/.exec(question!)?.[1] ?? 0),
          messages: question!.includes("removes this message and everything after it"),
          files: question!.includes("puts the files back"),
          forGood: question!.includes("cannot undo"),
        }).toEqual({
          agent: work.working,
          jobs,
          messages: mode !== "files",
          files: mode !== "conversation",
          forGood: true,
        });
      },
    ),
  );
});

it("rule: a rewind from the Command Center always asks first, in the words of its row", async () => {
  const chat = openChat();
  const description = "You cannot undo this. Removes your last message and the answer.";
  await assertProperty(
    asyncProperty(
      chatWork,
      constantFrom<RewindMode>("conversation", "files", "both"),
      boolean(),
      async (work, mode, answer) => {
        seedChats(SERVER_ID, [makeChat({ serverId: SERVER_ID, id: "chat", ...workFields(work) })]);
        seedProviderSubagents(SERVER_ID, "chat", work);
        screen.answer = answer;
        screen.events = [];

        await act(() =>
          chat.result.current.rewindAgent({ mode, rewoundText: "Fix login", description }),
        );

        const [question, ...after] = screen.events;
        expect(question!.split("\n").at(-1)).toBe(description);
        expect(question!.includes("stops the agent")).toBe(work.working);
        expect(after).toEqual(answer ? ["went back"] : []);
      },
    ),
  );
});

it("asks before a rewind stops a working chat, and leaves it alone on a no", async () => {
  const working = workFields({ working: true, jobs: 0, jobsReportedAs: "summary" });
  seedChats(SERVER_ID, [makeChat({ serverId: SERVER_ID, id: "chat", ...working })]);
  screen.answer = false;

  await expect(goBack(openChat(), "conversation")).resolves.toEqual([
    [
      "This stops the agent. It is working now.",
      "It removes this message and everything after it.",
      "You cannot undo this.",
    ].join("\n"),
  ]);
});
