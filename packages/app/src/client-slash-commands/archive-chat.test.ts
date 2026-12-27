import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { assert as assertProperty, asyncProperty, boolean } from "fast-check";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import {
  chatFamily,
  makeChat,
  readStops,
  seedChats,
  seedProviderWork,
  workFields,
} from "@/test/chat-family";
import { seedSessionHosts } from "@/test/seed-session";
import { archiveChatByCommand } from "./archive-chat";

const SERVER_ID = "server-exit";

beforeEach(() => {
  seedSessionHosts([SERVER_ID]);
  useSessionStore.getState().initializeSession(SERVER_ID, {} as DaemonClient);
});
afterEach(() => {
  seedSessionHosts([]);
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

/** Sends `/exit` in the chat and answers its question; returns all that happened, in order. */
async function exitChat(agentId: string, title: string | null, answer: boolean): Promise<string[]> {
  const events: string[] = [];
  await archiveChatByCommand({
    serverId: SERVER_ID,
    agent: { id: agentId, title },
    confirm: async (dialog) => {
      events.push(dialog.message);
      return answer;
    },
    leaveChat: () => {
      events.push("left the chat");
    },
    archive: async () => {
      events.push("archived");
    },
  });
  return events;
}

it("rule: /exit and /clear say how many agents and jobs they stop, and stop nothing before a yes", async () => {
  await assertProperty(
    asyncProperty(chatFamily(SERVER_ID), boolean(), async (family, answer) => {
      seedChats(SERVER_ID, family.chats);
      seedProviderWork(SERVER_ID, family);
      const title = family.chats[0]!.title;

      const [question, ...after] = await exitChat(family.rootId, title, answer);

      expect(readStops(question!)).toEqual(family.stops);
      expect(after).toEqual(answer ? ["left the chat", "archived"] : []);
    }),
  );
});

it("says that a chat with 3 working subagents stops 4 agents", async () => {
  const working = workFields({ working: true, jobs: 0, jobsReportedAs: "summary" });
  seedChats(SERVER_ID, [
    makeChat({ serverId: SERVER_ID, id: "job", ...working }),
    ...["one", "two", "three"].map((id) =>
      makeChat({ serverId: SERVER_ID, id, parentAgentId: "job", ...working }),
    ),
  ]);

  await expect(exitChat("job", "job", false)).resolves.toEqual([
    "4 running agents will be stopped (Undo cannot resume a stopped turn)\nYou can bring it back from Archived with Unarchive.",
  ]);
});
