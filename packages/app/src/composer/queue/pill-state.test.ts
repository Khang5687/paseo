import { describe, expect, it } from "vitest";
import {
  nextPillState,
  readQueueChange,
  RESTING_PILL,
  UNSURE_MS,
  type GoneMessage,
  type PillEvent,
  type PillState,
  type QueueChange,
  type SeenMessage,
  type SeenQueue,
} from "./pill-state";

const seen = (id: string, patch: Partial<SeenMessage> = {}): SeenMessage => ({
  id,
  isDispatching: false,
  isTakenBack: false,
  ...patch,
});
const queue = (messages: SeenMessage[], isLive = true): SeenQueue => ({ messages, isLive });
const NOTHING: QueueChange = { isTaken: false, unsure: [] };
const unsure = (...ids: string[]): QueueChange => ({
  isTaken: false,
  unsure: ids.map((id): GoneMessage => ({ id, isTakenBack: false })),
});
const queuedHere = (id: string, waiting: string[], flies = true): PillEvent => ({
  type: "changed",
  waiting,
  queuedHere: id,
  flies,
  at: 0,
  change: NOTHING,
});
const left = (
  waiting: string[],
  change: QueueChange = { isTaken: true, unsure: [] },
  at = 0,
): PillEvent => ({
  type: "changed",
  waiting,
  queuedHere: null,
  flies: true,
  at,
  change,
});
const after = (...events: PillEvent[]): PillState => events.reduce(nextPillState, RESTING_PILL);

describe("why a message left the queue", () => {
  const read = (
    before: SeenQueue,
    now: SeenQueue,
    { takenBack = [], delivered = [] }: { takenBack?: string[]; delivered?: string[] } = {},
  ) => readQueueChange(before, now, (id) => takenBack.includes(id), new Set(delivered));

  it("counts as taken only when the chat shows it", () => {
    const gone = queue([]);
    expect(read(queue([seen("a")]), gone, { delivered: ["a"] }).isTaken).toBe(true);
    expect(read(queue([seen("a", { isDispatching: true })]), gone)).toEqual(unsure("a"));
  });

  it("knows what he took back himself, before and in the same update", () => {
    const takenBack = { isTaken: false, unsure: [{ id: "a", isTakenBack: true }] };
    expect(read(queue([seen("a", { isTakenBack: true })]), queue([]))).toEqual(takenBack);
    expect(read(queue([seen("a")]), queue([]), { takenBack: ["a"] })).toEqual(takenBack);
    // The host had begun to send it, so it was too late for that.
    const late = queue([seen("a", { isTakenBack: true, isDispatching: true })]);
    expect(read(late, queue([]))).toEqual(unsure("a"));
  });

  it("says nothing of rows from the last visit", () => {
    const delivered = ["a"];
    expect(read(queue([seen("a")], false), queue([]), { delivered })).toEqual(NOTHING);
    expect(read(queue([seen("a")]), queue([], false), { delivered })).toEqual(NOTHING);
  });
});

describe("the pill", () => {
  it("lights and swells once per message that lands", () => {
    const inTheAir = after(queuedHere("a", ["a"]));
    expect(inTheAir).toMatchObject({ flying: "a", lit: 0, landed: 0 });
    expect(nextPillState(inTheAir, { type: "landed" })).toMatchObject({
      flying: null,
      lit: 1,
      landed: 1,
    });
  });

  it("lands the first message when the second leaves", () => {
    expect(after(queuedHere("a", ["a"]), queuedHere("b", ["a", "b"]))).toMatchObject({
      flying: "b",
      lit: 1,
      landed: 1,
      queuedHere: 2,
    });
  });

  it("does not land a message that is gone", () => {
    expect(after(queuedHere("a", ["a"]), left([], NOTHING))).toMatchObject({
      flying: null,
      lit: 0,
      isSent: false,
    });
  });

  it("keeps saying Sent until the next message lands", () => {
    const flying = after(left([]), queuedHere("b", ["b"]));
    expect(flying.isSent).toBe(true);
    expect(nextPillState(flying, { type: "landed" }).isSent).toBe(false);
  });

  it("says Sent only when nothing is left", () => {
    expect(after(left([]))).toMatchObject({ isSent: true, lit: 1 });
    expect(after(left(["b"]))).toMatchObject({ isSent: false, lit: 1 });
    const gone = left([], unsure("a"));
    expect(after(gone, { type: "found taken", ids: ["a"], isLast: true })).toMatchObject({
      isSent: true,
      unsure: [],
    });
    expect(after(gone, { type: "gave up", at: UNSURE_MS })).toEqual(RESTING_PILL);
  });

  it("looks for each message that left, and for each as long", () => {
    const both = after(
      left(["b"], unsure("a")),
      left([], unsure("b"), 100),
      queuedHere("c", ["c"]),
    );
    expect(both.unsure.map(({ id }) => id)).toEqual(["a", "b"]);
    const later = nextPillState(both, { type: "gave up", at: UNSURE_MS });
    expect(later.unsure.map(({ id }) => id)).toEqual(["b"]);
    const found = nextPillState(both, { type: "found taken", ids: ["a"], isLast: false });
    expect(found.unsure.map(({ id }) => id)).toEqual(["b"]);
  });
});
