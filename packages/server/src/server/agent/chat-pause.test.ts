import { expect, test } from "vitest";
import { ChatPauses, type PausableChat } from "./chat-pause.js";

const held = (id: string): PausableChat => ({
  id,
  labels: {},
  pausedAt: "2026-12-24T10:00:00.000Z",
  pausedBy: "main",
});

test("a chat archived while its wake waits in line keeps its mark, so Undo restores the hold", async () => {
  const chats = new Map([held("near"), held("far")].map((chat) => [chat.id, chat]));
  const archived = new Set(["main"]);
  const background: Promise<void>[] = [];
  const pauses = new ChatPauses({
    read: async (id) => (archived.has(id) ? null : (chats.get(id) ?? null)),
    list: async () => [...chats.values()].filter((chat) => !archived.has(chat.id)),
    write: async (id, change) => {
      const chat = chats.get(id)!;
      const pause = change(chat);
      if (!pause) return false;
      chats.set(id, { id, labels: chat.labels, ...pause });
      return true;
    },
    // The workspace's archive of "near" was already in its lane when the wake got in line.
    inLane: async (id, task) => {
      if (id === "near") archived.add(id);
      return task();
    },
    inBackground: (task) => background.push(task),
    onChildError: (_id, error) => {
      throw error;
    },
  });

  pauses.holderArchived("main");
  await Promise.all(background);

  expect(chats.get("far")?.pausedBy).toBeUndefined();
  expect(chats.get("near")?.pausedBy).toBe("main");
});
