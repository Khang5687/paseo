import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

/**
 * Whether the Watch column shows beside chats when the window has room for it. Stored per
 * device: a big desk monitor and a laptop can differ.
 */
interface WatchColumnState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

const WatchColumnPersistedStateSchema = z.strictObject({
  open: z.boolean(),
});

export const useWatchColumnStore = create<WatchColumnState>()(
  persist(
    (set) => ({
      open: true,
      setOpen: (open) => set({ open }),
    }),
    {
      name: "watch-column-open",
      storage: createValidatedPersistStorage(AsyncStorage, WatchColumnPersistedStateSchema),
      partialize: (state) => ({ open: state.open }),
      version: 1,
    },
  ),
);
