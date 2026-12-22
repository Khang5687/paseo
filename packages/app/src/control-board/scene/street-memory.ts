import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import type { StreetMemory } from "./street-model";

const StreetMemorySchema = z.strictObject({
  size: z.enum(["small", "half"]),
  spots: z.record(
    z.string(),
    z.strictObject({ spot: z.number().int().nonnegative(), sign: z.string(), seen: z.number() }),
  ),
});

/** What this device keeps of the street: how big he left it, and which project stands where. */
export const useStreetMemory = create<z.infer<typeof StreetMemorySchema>>()(
  persist(() => ({ size: "half" as "small" | "half", spots: {} as StreetMemory }), {
    name: "control-board-street",
    version: 1,
    storage: createValidatedPersistStorage(AsyncStorage, StreetMemorySchema),
  }),
);
