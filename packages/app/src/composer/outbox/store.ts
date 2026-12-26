import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { countOutboxPhotos, OutboxEntrySchema, type OutboxEntry } from "./model";

const OUTBOX_STORE_VERSION = 1;

interface OutboxState {
  entries: Record<string, OutboxEntry>;
  /**
   * The messages no composer waits for: whether each waits for its host now. Not saved: a restart
   * finds out again.
   */
  waiting: Record<string, boolean>;
  setWaiting: (id: string, waiting: boolean) => void;
  /** The messages their connected host has not answered for a few seconds. */
  unanswered: Record<string, true>;
  setUnanswered: (id: string, isUnanswered: boolean) => void;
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
        set((state) =>
          state.waiting[id] === waiting ? state : { waiting: { ...state.waiting, [id]: waiting } },
        ),
      unanswered: {},
      setUnanswered: (id, isUnanswered) =>
        set((state) => {
          if (id in state.unanswered === isUnanswered) return state;
          const { [id]: _was, ...unanswered } = state.unanswered;
          return { unanswered: isUnanswered ? { ...unanswered, [id]: true } : unanswered };
        }),
      put: (entry) => set((state) => ({ entries: { ...state.entries, [entry.id]: entry } })),
      remove: (id) =>
        set((state) => {
          if (!(id in state.entries)) return state;
          const { [id]: _removed, ...entries } = state.entries;
          const { [id]: _was, ...waiting } = state.waiting;
          return { entries, waiting };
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

/** One chat's newest entry that ended without being sent; its composer gets it back. */
export function selectReturnedEntry(
  state: Pick<OutboxState, "entries">,
  chat: { serverId: string; agentId: string },
): OutboxEntry | null {
  return newestOf(state, chat, (entry) => entry.failure !== null);
}

/** One chat's newest entry whose photos are uploading now: "Sending 2 of 4 photos". */
export function selectUploadingEntry(
  state: Pick<OutboxState, "entries" | "waiting">,
  chat: { serverId: string; agentId: string },
): OutboxEntry | null {
  return newestOf(
    state,
    chat,
    (entry) => entry.failure === null && !state.waiting[entry.id] && countOutboxPhotos(entry) > 0,
  );
}

function newestOf(
  state: Pick<OutboxState, "entries">,
  chat: { serverId: string; agentId: string },
  matches: (entry: OutboxEntry) => boolean,
): OutboxEntry | null {
  let newest: OutboxEntry | null = null;
  for (const entry of Object.values(state.entries)) {
    if (entry.serverId !== chat.serverId || entry.agentId !== chat.agentId) continue;
    if (!matches(entry)) continue;
    if (!newest || entry.createdAt > newest.createdAt) newest = entry;
  }
  return newest;
}

/**
 * What holds a message up: its host is away (`cancellable`, or `may-have-arrived` when it left the
 * device once and only its answer is missing), or the host takes long to answer (`sending`).
 */
export function selectMessageWait(
  state: Pick<OutboxState, "entries" | "waiting" | "unanswered">,
  id: string | undefined,
): "cancellable" | "may-have-arrived" | "sending" | null {
  const entry = id === undefined ? undefined : state.entries[id];
  if (!entry || entry.failure !== null) return null;
  if (!state.waiting[entry.id]) return entry.id in state.unanswered ? "sending" : null;
  return entry.sendStarted ? "may-have-arrived" : "cancellable";
}

/** The ❓ questions whose answers go out by themselves, by chat: their cards are away until then. */
export function listQuestionsOnTheWay(
  state: Pick<OutboxState, "entries" | "waiting">,
): Array<{ serverId: string; agentId: string; questionId: string }> {
  return Object.values(state.entries).flatMap(({ id, serverId, agentId, questionIds, failure }) =>
    failure === null && id in state.waiting
      ? (questionIds ?? []).map((questionId) => ({ serverId, agentId, questionId }))
      : [],
  );
}
