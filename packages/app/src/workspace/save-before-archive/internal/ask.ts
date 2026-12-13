import { create } from "zustand";
import type { WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import { useSessionStore } from "@/stores/session-store";

export type SaveBeforeArchiveChoice = "save" | "now";

export interface SaveBeforeArchiveAsk {
  /** The workspaces whose chats still list open work, with what each lists. */
  workspaces: Array<{ name: string; chats: WorkspaceOpenWorkChat[] }>;
  /** How many workspaces the archive covers in all, open work or not. */
  totalCount: number;
}

interface SaveBeforeArchiveAskState {
  ask: SaveBeforeArchiveAsk | null;
  onAnswer: ((choice: SaveBeforeArchiveChoice | null) => void) | null;
  open: (
    ask: SaveBeforeArchiveAsk,
    onAnswer: (choice: SaveBeforeArchiveChoice | null) => void,
  ) => void;
  /** Closes the box and reports the choice, or null for Cancel. */
  answer: (choice: SaveBeforeArchiveChoice | null) => void;
}

/** Holds the open "save it first?" box. `SaveBeforeArchiveHost` renders it. */
export const useSaveBeforeArchiveAskStore = create<SaveBeforeArchiveAskState>((set, get) => ({
  ask: null,
  onAnswer: null,
  open: (ask, onAnswer) => {
    get().onAnswer?.(null);
    set({ ask, onAnswer });
  },
  answer: (choice) => {
    const { onAnswer } = get();
    set({ ask: null, onAnswer: null });
    onAnswer?.(choice);
  },
}));

/**
 * Asks "save it first?" outside React. Resolves null when you cancel or another ask replaces it.
 * Needs `SaveBeforeArchiveHost` mounted, as the app root does.
 */
export function askSaveBeforeArchive(
  ask: SaveBeforeArchiveAsk,
): Promise<SaveBeforeArchiveChoice | null> {
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  let resolve!: (choice: SaveBeforeArchiveChoice | null) => void;
  const promise = new Promise<SaveBeforeArchiveChoice | null>((settle) => {
    resolve = settle;
  });
  useSaveBeforeArchiveAskStore.getState().open(ask, resolve);
  return promise;
}

export function supportsSaveBeforeArchive(serverId: string): boolean {
  return (
    useSessionStore.getState().sessions[serverId]?.serverInfo?.features?.saveBeforeArchive === true
  );
}
