import { create } from "zustand";
import { NO_VISITS, type Visits } from "./model";

/** One history per window, in memory only: a restart starts empty. */
export const useVisitStore = create<Visits>(() => NO_VISITS);
