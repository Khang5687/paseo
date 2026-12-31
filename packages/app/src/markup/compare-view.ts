import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

/** Slide moves a split over the pair, Flip swaps the two in place, Both shows them apart. */
export type CompareView = "slide" | "flip" | "both";

const PersistedSchema = z.strictObject({ view: z.enum(["slide", "flip", "both"]) });

/** The way to compare chosen last, kept on this device. */
export const useCompareViewStore = create<{
  view: CompareView;
  setView: (view: CompareView) => void;
}>()(
  persist(
    (set) => ({
      view: "slide",
      setView: (view) => set({ view }),
    }),
    {
      name: "paseo-compare-view",
      version: 1,
      storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
      partialize: ({ view }) => ({ view }),
    },
  ),
);

/**
 * The ways that work for a pair. A split needs both pictures to have one shape. A phone has room
 * for two pictures only when each is whole anyway.
 */
export function compareViewsFor(sameShape: boolean, compact: boolean): CompareView[] {
  if (!sameShape) return ["flip", "both"];
  return compact ? ["slide", "flip"] : ["slide", "flip", "both"];
}
