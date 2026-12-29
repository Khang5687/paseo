// What the scene host does with its one web view (docs/control-board.md, "The street"). Kept pure
// so the warm, cold and page-gone paths are tested without a WebView.

export type SceneEntryKind = "warm" | "cold";

export interface SceneHostState {
  /** Bumps for every new web view: a mount, or a page the system killed. Used as its React key. */
  generation: number;
  mounted: boolean;
  /** This web view has drawn at least one frame, warm-up or live. */
  drawn: boolean;
  shown: boolean;
  /** The board is showing the scene and waits for its first live frame. */
  entry: { startedAt: number; kind: SceneEntryKind } | null;
}

export const INITIAL_SCENE_HOST_STATE: SceneHostState = {
  generation: 0,
  mounted: false,
  drawn: false,
  shown: false,
  entry: null,
};

/** A press on Board this long ago still counts as the start of the entry; older, the start is when the scene showed. */
export const BOARD_PRESS_WINDOW_MS = 5000;
/** The warm page waits this long after the app container mounts, so it never slows the first screen. */
export const WARM_START_DELAY_MS = 1500;
/** The board's scene window and the web view over it share these corners. */
export const SCENE_CORNER_RADIUS = 10;

export interface SceneMountInput {
  keepWarm: boolean;
  /** WARM_START_DELAY_MS has passed since the host started. */
  settled: boolean;
  shown: boolean;
}

/** Deaths inside this window count together. */
const DEATHS_WINDOW_MS = 120_000;
const DEATHS_TO_GIVE_UP = 3;

/** The system kills the page as fast as it loads: this device has no room for it. */
export function diesTooOften(deaths: readonly number[], now: number): boolean {
  return deaths.filter((at) => now - at <= DEATHS_WINDOW_MS).length >= DEATHS_TO_GIVE_UP;
}

/** The street is on whenever the host renders. Warm: kept once the app settles. Cold: only on the board. */
export function shouldMountScene(input: SceneMountInput): boolean {
  return input.shown || (input.keepWarm && input.settled);
}

export type SceneHostEvent =
  | { type: "sync"; mounted: boolean; shown: boolean; now: number; boardPressAt: number | null }
  | { type: "frame"; live: boolean; now: number }
  | { type: "pageGone" };

export interface SceneHostStep {
  state: SceneHostState;
  /** Set when this event ended an entry: press (or show) to the first live frame. */
  measured: { kind: SceneEntryKind; ms: number } | null;
}

function entryStart(now: number, boardPressAt: number | null): number {
  if (
    boardPressAt !== null &&
    now - boardPressAt >= 0 &&
    now - boardPressAt <= BOARD_PRESS_WINDOW_MS
  ) {
    return boardPressAt;
  }
  return now;
}

function sync(
  state: SceneHostState,
  event: Extract<SceneHostEvent, { type: "sync" }>,
): SceneHostState {
  let next = state;
  if (event.shown && !state.shown) {
    // Warm only when this web view had drawn before the board showed it.
    const kind: SceneEntryKind = state.mounted && state.drawn ? "warm" : "cold";
    next = {
      ...next,
      shown: true,
      entry: { startedAt: entryStart(event.now, event.boardPressAt), kind },
    };
  } else if (!event.shown && state.shown) {
    next = { ...next, shown: false, entry: null };
  }
  if (event.mounted && !state.mounted) {
    next = { ...next, mounted: true, drawn: false, generation: state.generation + 1 };
  } else if (!event.mounted && state.mounted) {
    next = { ...next, mounted: false, drawn: false };
  }
  return next;
}

export function reduceSceneHost(state: SceneHostState, event: SceneHostEvent): SceneHostStep {
  if (event.type === "sync") return { state: sync(state, event), measured: null };
  if (event.type === "pageGone") {
    if (!state.mounted) return { state, measured: null };
    // A new page loads from nothing: an entry waiting on it is a cold one now.
    const entry = state.entry ? { ...state.entry, kind: "cold" as const } : null;
    return {
      state: { ...state, drawn: false, generation: state.generation + 1, entry },
      measured: null,
    };
  }
  if (!state.mounted) return { state, measured: null };
  const drawn = { ...state, drawn: true };
  if (!event.live || !state.entry || !state.shown) return { state: drawn, measured: null };
  return {
    state: { ...drawn, entry: null },
    measured: { kind: state.entry.kind, ms: Math.max(0, event.now - state.entry.startedAt) },
  };
}

/** The web view shows over the street's window only once it has drawn; until then the window is dark. */
export function isSceneOpaque(state: SceneHostState): boolean {
  return state.mounted && state.shown && state.drawn;
}
