// The places you opened, in order, with a cursor: what Back and Forward move through. Pure; the
// store and the route watcher are in store.ts and host.tsx. docs/back-forward.md.

export type VisitPlace =
  | { kind: "chat"; serverId: string; workspaceId: string }
  | { kind: "project"; viewKey: string }
  | { kind: "board" }
  | { kind: "needs-you" };

export interface Visits {
  places: readonly VisitPlace[];
  /** The last place opened or gone back to; -1 before the first one. */
  index: number;
  /** The place on screen, or null on a page that is no place (New, Notes, Settings). */
  current: VisitPlace | null;
}

/** False for a place that is gone, such as an archived chat. Back and Forward step over it. */
export type IsPlaceOpen = (place: VisitPlace) => boolean;

export const NO_VISITS: Visits = { places: [], index: -1, current: null };

const MAX_PLACES = 50;
const MAX_LISTED = 8;

export function placeKey(place: VisitPlace): string {
  switch (place.kind) {
    case "chat":
      return `chat:${place.serverId}:${place.workspaceId}`;
    case "project":
      return `project:${place.viewKey}`;
    case "board":
    case "needs-you":
      return place.kind;
  }
}

function isSamePlace(left: VisitPlace | null | undefined, right: VisitPlace | null): boolean {
  if (!left || !right) return !left && !right;
  return placeKey(left) === placeKey(right);
}

/** Records what is on screen now. Opening a new place drops everything ahead, as in a browser. */
export function recordVisit(visits: Visits, place: VisitPlace | null): Visits {
  if (isSamePlace(visits.current, place) && isSamePlace(visits.places[visits.index], place)) {
    return visits;
  }
  if (!place || isSamePlace(visits.places[visits.index], place)) {
    return { ...visits, current: place };
  }
  const places = [...visits.places.slice(0, visits.index + 1), place].slice(-MAX_PLACES);
  return { places, index: places.length - 1, current: place };
}

/** Moves the cursor. `current` follows when the route lands. */
export function moveTo(visits: Visits, index: number): Visits {
  return { ...visits, index };
}

function openIndexes(visits: Visits, step: 1 | -1, isOpen: IsPlaceOpen, max: number): number[] {
  const { places, index, current } = visits;
  // From a page that is no place, Back returns to the last place itself.
  const start = step === -1 && !current ? index : index + step;
  const seen = new Set(current ? [placeKey(current)] : []);
  const found: number[] = [];
  for (let i = start; i >= 0 && i < places.length && found.length < max; i += step) {
    const place = places[i];
    if (!place || seen.has(placeKey(place)) || !isOpen(place)) continue;
    seen.add(placeKey(place));
    found.push(i);
  }
  return found;
}

/** Where Back goes, or null when there is nowhere to go. */
export function backIndex(visits: Visits, isOpen: IsPlaceOpen): number | null {
  return openIndexes(visits, -1, isOpen, 1)[0] ?? null;
}

/** Where Forward goes, or null when there is nowhere to go. */
export function forwardIndex(visits: Visits, isOpen: IsPlaceOpen): number | null {
  return openIndexes(visits, 1, isOpen, 1)[0] ?? null;
}

/** Whether Needs you opened this chat: he is in it, and the place before it is Needs you. */
export function cameFromNeedsYou(
  { places, index }: Visits,
  chat: { serverId: string; workspaceId: string },
): boolean {
  return (
    places[index - 1]?.kind === "needs-you" &&
    isSamePlace(places[index], {
      kind: "chat",
      serverId: chat.serverId,
      workspaceId: chat.workspaceId,
    })
  );
}

/** The last places behind, newest first, each one once: what holding Back lists. */
export function backList(visits: Visits, isOpen: IsPlaceOpen): number[] {
  return openIndexes(visits, -1, isOpen, MAX_LISTED);
}
