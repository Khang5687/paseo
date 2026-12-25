import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

// The replies typed on READY rows (docs/control-board.md). They wait for SEND, which can be after
// the app was closed, so they live on the device until they are sent or taken out.

const BoardReplySchema = z.strictObject({
  /** The chat's key, `serverId:workspaceId`; with the agent after it once the chat has a newer one. */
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

const SavedRepliesSchema = z.strictObject({ replies: z.record(z.string(), BoardReplySchema) });

interface BoardReplyState {
  replies: Record<string, BoardReply>;
  /** Replies emptied, sent or taken out since the app opened: an older copy read late stays out. */
  gone: ReadonlySet<string>;
  /** READY rows with the reply box open. A reply left from before opens its own. */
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
      const left = Object.values(replies).filter(
        ({ key }) => !current.gone.has(key) && !current.replies[key],
      );
      return {
        ...current,
        replies: { ...Object.fromEntries(left.map((r) => [r.key, r])), ...current.replies },
        replying: new Set([...left.map(({ key }) => key), ...current.replying]),
      };
    },
  }),
);

// What was typed or taken out before the saved replies were read is not on disk yet: the store
// drops writes while it reads.
useBoardReplies.persist.onFinishHydration(({ gone, replies }) => {
  if (gone.size > 0 || Object.keys(replies).length > 0) useBoardReplies.setState({});
});

/**
 * Saves a reply's words; blank words take the reply out. A reply he left for the chat's agent before
 * this one keeps its words and its agent, under a key of its own.
 */
export function saveBoardReply(reply: BoardReply): void {
  const kept = useBoardReplies.getState().replies[reply.key];
  const older = kept && kept.agentId !== reply.agentId ? kept : null;
  if (reply.text.trim().length === 0) {
    if (!older) takeOutBoardReply(reply.key);
    return;
  }
  const olderKey = older && `${older.key}:${older.agentId}`;
  useBoardReplies.setState(({ replies }) => ({
    replies: {
      ...replies,
      ...(older && olderKey ? { [olderKey]: { ...older, key: olderKey } } : null),
      [reply.key]: reply,
    },
  }));
}

/** The words waiting for this agent; "" when they wait for an agent the chat had before. */
export function useReplyText(chatKey: string, agentId: string | null): string {
  return useBoardReplies(({ replies }) => {
    const reply = replies[chatKey];
    return reply && reply.agentId === agentId ? reply.text : "";
  });
}

export function takeOutBoardReply(key: string): void {
  useBoardReplies.setState(({ replies, gone }) => {
    const { [key]: _out, ...left } = replies;
    return { replies: left, gone: new Set(gone).add(key) };
  });
}

export function setReplying(key: string, on: boolean): void {
  useBoardReplies.setState(({ replying }) => {
    const next = new Set(replying);
    if (on) next.add(key);
    else next.delete(key);
    return { replying: next };
  });
}
