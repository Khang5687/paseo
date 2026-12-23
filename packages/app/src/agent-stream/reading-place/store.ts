import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import type { Place } from "./model";

/** A chat nobody came back to in this many others opens at its end again. */
const MAX_PLACES = 100;

interface ReadingPlaceState {
  /** Keyed by host and agent, the last one read last. */
  places: Record<string, Place>;
  save: (key: string, place: Place | null) => void;
}

const PersistedSchema = z.strictObject({
  places: z.record(z.string(), z.strictObject({ epoch: z.string(), seq: z.number() })),
});

/** Where each chat was being read when it was not at its end. Stored per device. */
export const useReadingPlaceStore = create<ReadingPlaceState>()(
  persist(
    (set, get) => ({
      places: {},
      save: (key, place) => {
        const current = get().places[key];
        if (!place && !current) return;
        if (place && current?.seq === place.seq && current.epoch === place.epoch) return;
        const { [key]: _replaced, ...others } = get().places;
        const entries = Object.entries(others);
        if (place) entries.push([key, place]);
        set({ places: Object.fromEntries(entries.slice(-MAX_PLACES)) });
      },
    }),
    {
      name: "chat-reading-places",
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: (state) => ({ places: state.places }),
      version: 1,
    },
  ),
);
