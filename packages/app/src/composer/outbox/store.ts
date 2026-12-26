import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { OutboxEntrySchema, type OutboxEntry } from "./model";

const OUTBOX_STORE_VERSION = 1;

interface OutboxState {
  entries: Record<string, OutboxEntry>;
  put: (entry: OutboxEntry) => void;
  remove: (id: string) => void;
}

const PersistedSchema = z.strictObject({
  entries: z.record(z.string(), OutboxEntrySchema),
});

/** The phone's to-send list: messages with photos not yet taken by their host. */
export const useOutboxStore = create<OutboxState>()(
  persist(
    (set) => ({
      entries: {},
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
