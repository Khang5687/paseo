import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  AgentDraftSnapshotSummarySchema,
  QueuedAgentMessagePayloadSchema,
} from "@getpaseo/protocol/messages";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

/** A chat nobody opened in this many others asks its host again before it shows these rows. */
const MAX_CHATS = 100;
/** A queue with more text than this is not kept: the next visit waits for the host instead. */
const MAX_QUEUE_CHARS = 20_000;

const ChatSchema = z.strictObject({
  /** The earlier drafts behind the draft history button, newest first. */
  drafts: z.array(AgentDraftSnapshotSummarySchema).optional(),
  queue: z
    .strictObject({ held: z.boolean(), items: z.array(QueuedAgentMessagePayloadSchema) })
    .optional(),
  /** Whether the phone's status line had something to show. */
  line: z.literal(true).optional(),
});
type LastSeenChat = z.infer<typeof ChatSchema>;
export type LastSeenQueue = NonNullable<LastSeenChat["queue"]>;

interface LastSeenState {
  /** Keyed by host and agent, the last one changed last. */
  chats: Record<string, LastSeenChat>;
  save: (key: string, change: Partial<LastSeenChat>) => void;
}

const PersistedSchema = z.strictObject({ chats: z.record(z.string(), ChatSchema) });

export function lastSeenKey(serverId: string, agentId: string): string {
  return `${serverId}:${agentId}`;
}

/**
 * What stood above each chat's message box when it was last on screen. Only the host knows it, and
 * its answer comes after the chat is drawn, so the end of the chat would move up under the
 * reader's eyes. These rows stand in until that answer. Stored per device.
 */
export const useLastSeenStore = create<LastSeenState>()(
  persist(
    (set, get) => ({
      chats: {},
      save: (key, change) => {
        const { [key]: current, ...others } = get().chats;
        const next = withoutEmpty({ ...current, ...change });
        if (JSON.stringify(next) === JSON.stringify(withoutEmpty({ ...current }))) return;
        const entries = Object.entries(others);
        if (Object.keys(next).length > 0) entries.push([key, next]);
        set({ chats: Object.fromEntries(entries.slice(-MAX_CHATS)) });
      },
    }),
    {
      name: "composer-last-seen",
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: (state) => ({ chats: state.chats }),
      version: 1,
    },
  ),
);

/** In one key order, so equal chats compare equal. */
function withoutEmpty({ drafts, queue, line }: LastSeenChat): LastSeenChat {
  const keepsQueue =
    queue && queue.items.length > 0 && JSON.stringify(queue).length <= MAX_QUEUE_CHARS;
  return {
    ...(drafts && drafts.length > 0 ? { drafts } : {}),
    ...(keepsQueue ? { queue } : {}),
    ...(line ? { line } : {}),
  };
}
