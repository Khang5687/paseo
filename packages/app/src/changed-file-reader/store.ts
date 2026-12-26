import { create } from "zustand";

interface ChangedFileReaderState {
  /** The window has room for a file beside the chat and is driven by touch. Set by the app shell. */
  available: boolean;
  /** The changed file open beside the chat, by workspace. Never saved: a restart opens the chat. */
  pathByWorkspace: Record<string, string>;
  setAvailable: (available: boolean) => void;
  open: (workspaceKey: string, path: string) => void;
  close: (workspaceKey: string) => void;
}

/**
 * One changed file read beside the chat, in the trailing region the Explorer sidebar normally has.
 * Everything else (the folded chat list, the hidden Explorer, the widths) is derived from it, so
 * closing the file is the only step needed to bring them back.
 */
export const useChangedFileReaderStore = create<ChangedFileReaderState>()((set) => ({
  available: false,
  pathByWorkspace: {},
  setAvailable: (available) =>
    set((state) => (state.available === available ? state : { available })),
  open: (workspaceKey, path) =>
    set((state) =>
      state.pathByWorkspace[workspaceKey] === path
        ? state
        : { pathByWorkspace: { ...state.pathByWorkspace, [workspaceKey]: path } },
    ),
  close: (workspaceKey) =>
    set((state) => {
      if (state.pathByWorkspace[workspaceKey] === undefined) return state;
      const { [workspaceKey]: _closed, ...pathByWorkspace } = state.pathByWorkspace;
      return { pathByWorkspace };
    }),
}));

/** The file on screen beside the chat. Turning an iPad upright hides it; turning back shows it. */
export function selectChangedFileBeside(
  state: Pick<ChangedFileReaderState, "available" | "pathByWorkspace">,
  workspaceKey: string | null,
): string | null {
  if (!state.available || workspaceKey === null) return null;
  return state.pathByWorkspace[workspaceKey] ?? null;
}

export function useChangedFileBeside(workspaceKey: string | null): string | null {
  return useChangedFileReaderStore((state) => selectChangedFileBeside(state, workspaceKey));
}

export function isChangedFileBesideOpen(workspaceKey: string): boolean {
  return selectChangedFileBeside(useChangedFileReaderStore.getState(), workspaceKey) !== null;
}
