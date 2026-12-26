import { describe, expect, it } from "vitest";
import {
  backIndex,
  backList,
  forwardIndex,
  moveTo,
  NO_VISITS,
  placeKey,
  recordVisit,
  type IsPlaceOpen,
  type VisitPlace,
  type Visits,
} from "./model";

const chat = (workspaceId: string): VisitPlace => ({ kind: "chat", serverId: "s", workspaceId });
const BOARD: VisitPlace = { kind: "board" };
const PROJECT: VisitPlace = { kind: "project", viewKey: "p" };
const allOpen: IsPlaceOpen = () => true;
const without =
  (...gone: string[]) =>
  (place: VisitPlace) =>
    place.kind !== "chat" || !gone.includes(place.workspaceId);

function visit(...places: (VisitPlace | null)[]): Visits {
  return places.reduce<Visits>(recordVisit, NO_VISITS);
}

function keyAt(visits: Visits, index: number | null): string | null {
  const place = index === null ? undefined : visits.places[index];
  return place ? placeKey(place) : null;
}

/** Presses Back or Forward and lets the route land. */
function press(visits: Visits, find: typeof backIndex, isOpen = allOpen): Visits {
  const index = find(visits, isOpen);
  if (index === null) throw new Error("nowhere to go");
  return recordVisit(moveTo(visits, index), visits.places[index] ?? null);
}

describe("visit history", () => {
  it("has nowhere to go before the second place", () => {
    for (const visits of [NO_VISITS, visit(chat("a")), visit(chat("a"), chat("a"))]) {
      expect(backIndex(visits, allOpen)).toBeNull();
      expect(forwardIndex(visits, allOpen)).toBeNull();
    }
  });

  it("goes back and forward through chats, project pages and the Board", () => {
    let visits = visit(chat("a"), PROJECT, BOARD);
    visits = press(visits, backIndex);
    expect(visits.current).toEqual(PROJECT);
    visits = press(visits, backIndex);
    expect(visits.current).toEqual(chat("a"));
    expect(backIndex(visits, allOpen)).toBeNull();
    visits = press(press(visits, forwardIndex), forwardIndex);
    expect(visits.current).toEqual(BOARD);
    expect(forwardIndex(visits, allOpen)).toBeNull();
  });

  it("drops what was ahead when you open a new place", () => {
    const visits = recordVisit(press(visit(chat("a"), chat("b")), backIndex), chat("c"));
    expect(visits.places.map(placeKey)).toEqual(["chat:s:a", "chat:s:c"]);
    expect(forwardIndex(visits, allOpen)).toBeNull();
  });

  it("returns to the last place from a page that is no place, and keeps what was ahead", () => {
    const visits = recordVisit(press(visit(chat("a"), chat("b")), backIndex), null);
    expect(keyAt(visits, backIndex(visits, allOpen))).toBe("chat:s:a");
    expect(keyAt(visits, forwardIndex(visits, allOpen))).toBe("chat:s:b");
    expect(recordVisit(visits, chat("a")).places).toHaveLength(2);
  });

  it("steps over archived places in both directions", () => {
    const visits = visit(chat("a"), chat("gone"), chat("b"));
    const isOpen = without("gone");
    expect(keyAt(visits, backIndex(visits, isOpen))).toBe("chat:s:a");
    const back = press(visits, backIndex, isOpen);
    expect(keyAt(back, forwardIndex(back, isOpen))).toBe("chat:s:b");
  });

  it("does not offer the place on screen when only an archived one lies between", () => {
    const visits = visit(chat("a"), chat("gone"), chat("a"));
    expect(backIndex(visits, without("gone"))).toBeNull();
  });

  it("goes two back on two quick presses, before the first route lands", () => {
    const visits = visit(chat("a"), chat("b"), chat("c"));
    const first = moveTo(visits, backIndex(visits, allOpen) ?? -1);
    expect(keyAt(first, backIndex(first, allOpen))).toBe("chat:s:a");
  });

  it("lists the last 8 places once each, newest first", () => {
    const ids = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    const visits = visit(...ids.map(chat), chat("8"), chat("here"));
    expect(backList(visits, allOpen).map((index) => keyAt(visits, index))).toEqual(
      ["8", "9", "7", "6", "5", "4", "3", "2"].map((id) => `chat:s:${id}`),
    );
  });

  it("keeps the newest 50 places", () => {
    const visits = visit(...Array.from({ length: 60 }, (_, i) => chat(String(i))));
    expect(visits.places).toHaveLength(50);
    expect(visits.index).toBe(49);
    expect(keyAt(visits, 0)).toBe("chat:s:10");
  });
});
