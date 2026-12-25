import { create } from "zustand";

export interface AddProjectFlowRequest {
  id: number;
  preferredHostId?: string;
  /** The New workspace form the flow was opened from; its unsent words go to the added project. */
  draftKey?: string;
}

export interface AddProjectFlowStoreState {
  request: AddProjectFlowRequest | null;
  /** The parent directory last used to clone or create a project, per host, for this session. */
  lastLocationByHost: Record<string, string>;
  open: (preferredHostId?: string, from?: Pick<AddProjectFlowRequest, "draftKey">) => void;
  close: () => void;
  rememberLocation: (hostId: string, location: string) => void;
}

let nextRequestId = 1;

export const useAddProjectFlowStore = create<AddProjectFlowStoreState>((set) => ({
  request: null,
  lastLocationByHost: {},
  open: (preferredHostId, from) => {
    set({
      request: {
        id: nextRequestId++,
        ...(preferredHostId ? { preferredHostId } : {}),
        ...from,
      },
    });
  },
  close: () => set({ request: null }),
  rememberLocation: (hostId, location) =>
    set((state) => ({ lastLocationByHost: { ...state.lastLocationByHost, [hostId]: location } })),
}));
