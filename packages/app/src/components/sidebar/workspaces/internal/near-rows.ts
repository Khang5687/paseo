import type { SidebarSection } from "./types";

/** Rows built per idle step: a step stays inside one frame on a slow computer. */
const ROWS_PER_STEP = 4;
/** What a scroll builds past the bottom edge, in viewport heights. */
const SCREENS_AHEAD = 2;

type Unschedule = () => void;

export interface NearRows {
  /** The rows the list shows now, top to bottom. */
  setOrder(keys: readonly string[]): void;
  /** Builds every row above `bottom`, in pixels from the top of the list, and two screens more. */
  scrolled(input: { top: number; height: number }): void;
  isNear(key: string): boolean;
  subscribe(listener: () => void): () => void;
  /** Starts building the rest while nothing else runs; returns how to stop. */
  start(): () => void;
}

/**
 * Which sidebar rows are built. A long list builds the first screens at once and the rest a few at
 * a time while the app is idle, so its rows do not hold up the first paint.
 *
 * Rows only ever count from the top, and a built row stays built: every row above the screen has
 * its real height, so nothing jumps. `rowHeight` is the least a row can be, so a list position
 * never has more rows above it than its pixels divided by `rowHeight`.
 */
export function createNearRows(input: {
  rowHeight: number;
  firstRows: number;
  whenIdle: (step: () => void) => Unschedule;
}): NearRows {
  const { rowHeight, firstRows, whenIdle } = input;
  const listeners = new Set<() => void>();
  const built = new Set<string>();
  let order: readonly string[] = [];
  let count = firstRows;
  let running = false;
  let unschedule: Unschedule | null = null;

  function build(): void {
    let changed = false;
    for (const key of order.slice(0, count)) {
      if (built.has(key)) continue;
      built.add(key);
      changed = true;
    }
    if (changed) for (const listener of listeners) listener();
  }

  function schedule(): void {
    if (!running || unschedule || count >= order.length) return;
    unschedule = whenIdle(() => {
      unschedule = null;
      count += ROWS_PER_STEP;
      build();
      schedule();
    });
  }

  return {
    setOrder(keys) {
      order = keys;
      build();
      schedule();
    },
    scrolled({ top, height }) {
      const needed = Math.ceil((top + height * (1 + SCREENS_AHEAD)) / rowHeight);
      if (needed <= count) return;
      count = needed;
      build();
    },
    isNear: (key) => built.has(key),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      running = true;
      schedule();
      return () => {
        running = false;
        unschedule?.();
        unschedule = null;
      };
    },
  };
}

/** The keys of the rows the sections show, top to bottom, whatever chat is open. */
export function shownRowKeys(sections: readonly SidebarSection[]): string[] {
  const keys: string[] = [];
  const visit = (section: SidebarSection) => {
    const { rows } = section;
    if (rows?.kind === "all") for (const row of rows.items) keys.push(row.key);
    if (rows?.kind === "truncated") {
      const shown = rows.expanded ? rows.allItems : rows.baselineItems;
      for (const row of shown) keys.push(row.key);
    }
    for (const block of section.body) {
      if (block.kind === "sections") for (const child of block.items) visit(child);
    }
  };
  for (const section of sections) visit(section);
  return keys;
}
