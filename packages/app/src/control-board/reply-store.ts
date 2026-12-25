import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

// The replies typed on READY rows (docs/control-board.md). They wait for SEND, which can be after
// the app was closed, so they live on the device until they are sent or taken out.

const BoardReplySchema = z.strictObject({
  /** `boardReplyKey`. */
  key: z.string(),
  serverId: z.string(),
  workspaceId: z.string(),
  agentId: z.string(),
  projectName: z.string().nullable(),
  title: z.string(),
  text: z.string(),
});

/** A reply typed on a READY row; it goes out with the next SEND. */
export type BoardReply = z.infer<typeof BoardReplySchema>;

/**
 * One reply per agent: after /clear a chat goes on with a new agent, and what he wrote to the old
 * one stays its own.
 */
export function boardReplyKey(to: Pick<BoardReply, "serverId" | "workspaceId" | "agentId">) {
  return `${chatKeyOf(to)}:${to.agentId}`;
}

/** `serverId:workspaceId`, the chat's key on the whole board. */
export function chatKeyOf({ serverId, workspaceId }: Pick<BoardReply, "serverId" | "workspaceId">) {
  return `${serverId}:${workspaceId}`;
}

const SavedRepliesSchema = z.strictObject({ replies: z.record(z.string(), BoardReplySchema) });

interface BoardReplyState {
  replies: Record<string, BoardReply>;
  /** Keys of replies emptied, sent or taken out since the app opened: an older copy read late stays out. */
  gone: ReadonlySet<string>;
  /** Chats (`serverId:workspaceId`) with the reply box open. A reply left from before opens it. */
  replying: ReadonlySet<string>;
}

export const useBoardReplies = create<BoardReplyState>()(
  persist((): BoardReplyState => ({ replies: {}, gone: new Set(), replying: new Set() }), {
    name: "control-board-replies",
    version: 1,
    storage: createValidatedPersistStorage(AsyncStorage, SavedRepliesSchema),
    partialize: ({ replies }) => ({ replies }),
    merge: (saved, current) => {
      const { replies } = (saved as z.infer<typeof SavedRepliesSchema> | undefined) ?? {
        replies: {},
      };
      // COMPAT(boardReplyKey): added in v0.23.0, remove after 2027-06-25. Older apps saved a reply
      // under its chat alone.
      const left = Object.values(replies)
        .map((reply) => Object.assign(reply, { key: boardReplyKey(reply) }))
        .filter(({ key }) => !current.gone.has(key) && !current.replies[key]);
      return {
        ...current,
        replies: { ...Object.fromEntries(left.map((r) => [r.key, r])), ...current.replies },
        replying: new Set([...left.map(chatKeyOf), ...current.replying]),
      };
    },
  }),
);

// What was typed or taken out before the saved replies were read is not on disk yet: the store
// drops writes while it reads.
useBoardReplies.persist.onFinishHydration(({ gone, replies }) => {
  if (gone.size > 0 || Object.keys(replies).length > 0) useBoardReplies.setState({});
});

/** Saves a reply's words; blank words take the reply out. */
export function saveBoardReply(reply: Omit<BoardReply, "key">): void {
  const key = boardReplyKey(reply);
  if (reply.text.trim().length === 0) {
    takeOutBoardReply(key);
    return;
  }
  useBoardReplies.setState(({ replies }) => ({
    replies: { ...replies, [key]: { ...reply, key } },
  }));
}

export function takeOutBoardReply(key: string): void {
  useBoardReplies.setState(({ replies, gone }) => {
    const { [key]: _out, ...left } = replies;
    return { replies: left, gone: new Set(gone).add(key) };
  });
}

export function setReplying(chatKey: string, on: boolean): void {
  useBoardReplies.setState(({ replying }) => {
    const next = new Set(replying);
    if (on) next.add(chatKey);
    else next.delete(chatKey);
    return { replying: next };
  });
}
