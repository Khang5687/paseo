import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { OutboxEntrySchema, type OutboxEntry } from "./model";

const OUTBOX_STORE_VERSION = 1;

interface OutboxState {
  entries: Record<string, OutboxEntry>;
  /** Ids of messages that wait for their host now. Not saved: a restart finds out again. */
  waiting: Record<string, true>;
  setWaiting: (id: string, waiting: boolean) => void;
  put: (entry: OutboxEntry) => void;
  remove: (id: string) => void;
}

const PersistedSchema = z.strictObject({
  entries: z.record(z.string(), OutboxEntrySchema),
});

/** The device's to-send list: messages not yet taken by their host. */
export const useOutboxStore = create<OutboxState>()(
  persist(
    (set) => ({
      entries: {},
      waiting: {},
      setWaiting: (id, waiting) =>
        set((state) => {
          if (id in state.waiting === waiting) return state;
          const { [id]: _was, ...rest } = state.waiting;
          return { waiting: waiting ? { ...rest, [id]: true } : rest };
        }),
      put: (entry) => set((state) => ({ entries: { ...state.entries, [entry.id]: entry } })),
      remove: (id) =>
        set((state) => {
          if (!(id in state.entries)) return state;
          const { [id]: _removed, ...rest } = state.entries;
          return { entries: rest };
        }),
    }),
    {
      name: "paseo-send-outbox",
      version: OUTBOX_STORE_VERSION,
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: ({ entries }) => ({ entries }),
    },
  ),
);

export function waitForOutboxHydration(): Promise<void> {
  const { persist: persistApi } = useOutboxStore;
  if (persistApi.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = persistApi.onFinishHydration(() => {
      unsubscribe();
      resolve();
    });
  });
}

/** Photos the to-send list still has to upload; attachment GC keeps them. */
export function collectOutboxAttachmentIds(): Set<string> {
  const ids = new Set<string>();
  for (const entry of Object.values(useOutboxStore.getState().entries)) {
    for (const attachment of entry.attachments) {
      if (attachment.kind === "image") ids.add(attachment.metadata.id);
    }
  }
  return ids;
}

/**
 * One chat's newest entry still sending (`failed: false`, its composer's "Sending 2 of 4 photos"
 * line), or newest failed one (`failed: true`, handed back to its composer).
 */
export function selectChatOutboxEntry(
  state: Pick<OutboxState, "entries">,
  chat: { serverId: string; agentId: string; failed: boolean },
): OutboxEntry | null {
  let newest: OutboxEntry | null = null;
  for (const entry of Object.values(state.entries)) {
    if (entry.serverId !== chat.serverId || entry.agentId !== chat.agentId) continue;
    if ((entry.failure !== null) !== chat.failed) continue;
    if (!newest || entry.createdAt > newest.createdAt) newest = entry;
  }
  return newest;
}

/**
 * Where a message is while it is on the list, or null once it is off: it waits for its host,
 * `waiting-for-answer` when it left once and may have arrived, or it is on its way.
 */
export function selectOutboxMessage(
  state: Pick<OutboxState, "entries" | "waiting">,
  id: string | undefined,
): "waiting" | "waiting-for-answer" | "sending" | null {
  const entry = id === undefined ? undefined : state.entries[id];
  if (!entry || entry.failure !== null) return null;
  if (!(entry.id in state.waiting)) return "sending";
  return entry.sendStarted ? "waiting-for-answer" : "waiting";
}

/** The ❓ questions whose answers are on the list. */
export function listQuestionsOnTheWay(
  state: Pick<OutboxState, "entries">,
): Array<{ serverId: string; agentId: string; questionId: string }> {
  return Object.values(state.entries).flatMap(({ serverId, agentId, questionIds, failure }) =>
    failure === null
      ? (questionIds ?? []).map((questionId) => ({ serverId, agentId, questionId }))
      : [],
  );
}
