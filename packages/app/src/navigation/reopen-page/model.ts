import { z } from "zod";
import { create } from "zustand";
import type { Visits } from "@/navigation/visit-history/model";

// A phone shuts an app it does not show. Needs you and the board are app-wide pages, so the last
// chat (last-workspace-selection.ts) says nothing about them: this remembers the page he left the
// app on, for a start soon after. docs/expo-router.md, "Startup".

export const REOPEN_WITHIN_MS = 30 * 60_000;

const LeftPageSchema = z.object({
  page: z.enum(["needs-you", "board"]),
  leftAt: z.number(),
});

type LeftPage = z.infer<typeof LeftPageSchema>;
export type ReopenPage = LeftPage["page"];

export interface ReopenPageStorage {
  read: () => Promise<string | null>;
  write: (value: string) => Promise<void>;
  clear: () => Promise<void>;
}

interface ReopenPageState {
  isRead: boolean;
  left: LeftPage | null;
}

function parseLeftPage(value: string | null): LeftPage | null {
  if (!value) return null;
  try {
    return LeftPageSchema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

/** The page a start at `now` opens. A clock set back makes the time useless, so it opens none. */
export function pageToReopen(state: ReopenPageState, now: number): ReopenPage | null {
  const age = state.left ? now - state.left.leftAt : -1;
  return state.left && age >= 0 && age < REOPEN_WITHIN_MS ? state.left.page : null;
}

export function createReopenPage(storage: ReopenPageStorage) {
  const store = create<ReopenPageState>(() => ({ isRead: false, left: null }));

  return {
    store,

    async read(): Promise<void> {
      const saved = await storage.read().catch(() => null);
      // What this run already knows is newer.
      if (store.getState().isRead) return;
      store.setState({ isRead: true, left: parseLeftPage(saved) });
      // Used up at once: a page that crashes the app while it draws opens once, not on every start.
      if (saved !== null) void storage.clear().catch(() => {});
    },

    /** The app goes out of sight with this on screen. */
    leave(current: Visits["current"], now: number): void {
      const page = current?.kind;
      if (page !== "needs-you" && page !== "board") {
        this.forget();
        return;
      }
      const left = { page, leftAt: now };
      store.setState({ isRead: true, left });
      void storage.write(JSON.stringify(left)).catch(() => {});
    },

    /** A place opened: what he left is used up, also when storage has yet to say what it was. */
    forget(): void {
      const { isRead, left } = store.getState();
      if (isRead && !left) return;
      store.setState({ isRead: true, left: null });
      void storage.clear().catch(() => {});
    },
  };
}
