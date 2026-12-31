import type { CodeRowBox } from "@/code-note/model";

/** How long after the last change a line counts as reached. */
const SETTLED_MS = 500;

interface LandingList {
  lineCount: () => number;
  viewHeight: () => number;
  /** Where a drawn line sits in the content; nothing for a line that is not drawn. */
  boxOf: (index: number) => CodeRowBox | undefined;
  /** Scrolls to where the list guesses the line is. */
  scrollNear: (index: number) => void;
  scrollTo: (offset: number) => void;
}

export interface LineLanding {
  start: (index: number) => void;
  /** Lines were measured, or the view changed size. */
  changed: () => void;
  stop: () => void;
}

/**
 * Brings a line to the middle of a list whose rows get their height only when drawn. The guess for
 * a line far away can miss by screens, so it aims again as rows are measured, until the line is
 * drawn and nothing changes any more. After that every scroll is the reader's.
 */
export function createLineLanding(list: LandingList): LineLanding {
  let wanted: number | null = null;
  let aiming: ReturnType<typeof setTimeout> | undefined;
  let settling: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    wanted = null;
    clearTimeout(aiming);
    clearTimeout(settling);
    aiming = undefined;
  }

  function aim() {
    aiming = undefined;
    if (wanted === null) return;
    if (wanted >= list.lineCount()) return stop();
    clearTimeout(settling);
    const box = list.boxOf(wanted);
    if (!box) return list.scrollNear(wanted);
    // A line taller than the view shows from its start.
    const above = Math.max(0, (list.viewHeight() - box.height) / 2);
    list.scrollTo(Math.max(0, box.top - above));
    settling = setTimeout(stop, SETTLED_MS);
  }

  return {
    start(index) {
      stop();
      wanted = index;
      aim();
    },
    changed() {
      // Rows are measured many at a time; one aim answers them all.
      if (wanted !== null) aiming ??= setTimeout(aim, 0);
    },
    stop,
  };
}
