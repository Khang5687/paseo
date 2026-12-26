import { create } from "zustand";
import { countOutboxPhotos, type OutboxEntry } from "./model";
import { dropEntry, readSavedList, saveEntry } from "./saved-list";

interface OutboxState {
  entries: Record<string, OutboxEntry>;
  /**
   * The messages no composer waits for: whether each waits for its host now. Not saved: a restart
   * finds out again.
   */
  waiting: Record<string, boolean>;
  setWaiting: (id: string, waiting: boolean) => void;
  put: (entry: OutboxEntry) => void;
  remove: (id: string) => void;
}

/** This window's part of the device's to-send list: messages not yet taken by their host. */
export const useOutboxStore = create<OutboxState>()((set, get) => ({
  entries: {},
  waiting: {},
  setWaiting: (id, waiting) =>
    set((state) =>
      state.waiting[id] === waiting ? state : { waiting: { ...state.waiting, [id]: waiting } },
    ),
  put: (entry) => {
    set((state) => ({ entries: { ...state.entries, [entry.id]: entry } }));
    void saveEntry(entry);
  },
  remove: (id) => {
    if (!(id in get().entries)) return;
    set((state) => {
      const { [id]: _removed, ...entries } = state.entries;
      const { [id]: _was, ...waiting } = state.waiting;
      return { entries, waiting };
    });
    void dropEntry(id);
  },
}));

/** Photos the to-send list still has to upload, in every window; attachment GC keeps them. */
export async function readOutboxAttachmentIds(): Promise<string[]> {
  const saved = await readSavedList();
  // A device with no room left does not save the list, and its photos still go out.
  const all = { ...saved, ...useOutboxStore.getState().entries };
  return Object.values(all).flatMap((entry) =>
    entry.attachments.flatMap((it) => (it.kind === "image" ? [it.metadata.id] : [])),
  );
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
 * Whether a message waits for its host: `cancellable`, or `may-have-arrived` when it left the
 * device once and only its answer is missing. Null when it does not wait.
 */
export function selectMessageWait(
  state: Pick<OutboxState, "entries" | "waiting">,
  id: string | undefined,
): "cancellable" | "may-have-arrived" | null {
  const entry = id === undefined ? undefined : state.entries[id];
  if (!entry || entry.failure !== null || !state.waiting[entry.id]) return null;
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
