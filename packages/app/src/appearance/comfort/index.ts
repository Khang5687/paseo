import { create } from "zustand";
import { NO_COMFORT_PARTS, type ComfortPart, type ComfortParts } from "./settings";

/**
 * The parts at work, for code far from the settings query. `AppearanceProvider` writes it before
 * the first screen mounts, so a reader is right from its first render.
 */
const useComfortStore = create<ComfortParts>()(() => NO_COMFORT_PARTS);

export function setComfortParts(parts: ComfortParts): void {
  useComfortStore.setState(parts);
}

export function useComfortPart(part: ComfortPart): boolean {
  return useComfortStore((parts) => parts[part]);
}
