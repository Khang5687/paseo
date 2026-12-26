import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import type { StreetMemory } from "./street-model";

// Not strict: what an older build kept here has a size too, and its spots still count.
const StreetMemorySchema = z.object({
  spots: z.record(
    z.string(),
    z.strictObject({ spot: z.number().int().nonnegative(), sign: z.string(), seen: z.number() }),
  ),
});

/** What this device keeps of the street: which project stands where. */
export const useStreetMemory = create<z.infer<typeof StreetMemorySchema>>()(
  persist(() => ({ spots: {} as StreetMemory }), {
    name: "control-board-street",
    version: 1,
    storage: createValidatedPersistStorage(AsyncStorage, StreetMemorySchema),
  }),
);
