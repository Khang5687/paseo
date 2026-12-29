import { describe, expect, it } from "vitest";
import {
  nextPillState,
  readQueueChange,
  RESTING_PILL,
  type PillEvent,
  type PillState,
  type SeenMessage,
  type SeenQueue,
} from "./pill-state";

const seen = (id: string, patch: Partial<SeenMessage> = {}): SeenMessage => ({
  id,
  isDispatching: false,
  isBusy: false,
  ...patch,
});
const queue = (messages: SeenMessage[], isLive = true): SeenQueue => ({ messages, isLive });
const NOTHING = { isTaken: false, unsure: [] };
const queuedHere = (id: string, waiting: string[], flies = true): PillEvent => ({
  type: "changed",
  waiting,
  queuedHere: id,
  flies,
  change: NOTHING,
});
const left = (
  waiting: string[],
  change = { isTaken: true, unsure: [] as string[] },
): PillEvent => ({
  type: "changed",
  waiting,
  queuedHere: null,
  flies: true,
  change,
});
const after = (...events: PillEvent[]): PillState => events.reduce(nextPillState, RESTING_PILL);

describe("why a message left the queue", () => {
  const read = (
    before: SeenQueue,
    now: SeenQueue,
    { busy = [], delivered = [] }: { busy?: string[]; delivered?: string[] } = {},
  ) => readQueueChange(before, now, new Set(busy), new Set(delivered));

  it("counts as taken only when the chat shows it", () => {
    const gone = queue([]);
    expect(read(queue([seen("a")]), gone, { delivered: ["a"] }).isTaken).toBe(true);
    expect(read(queue([seen("a", { isDispatching: true })]), gone)).toEqual({
      isTaken: false,
      unsure: ["a"],
    });
  });

  it("knows what he took back himself, before and in the same update", () => {
    expect(read(queue([seen("a", { isBusy: true })]), queue([]))).toEqual(NOTHING);
    expect(read(queue([seen("a")]), queue([]), { busy: ["a"] })).toEqual(NOTHING);
    // Send now is a command too, and it does hand the message over.
    const sentNow = queue([seen("a", { isBusy: true, isDispatching: true })]);
    expect(read(sentNow, queue([])).unsure).toEqual(["a"]);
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
    const unsure = left([], { isTaken: false, unsure: ["a"] });
    expect(after(unsure, { type: "found taken", isLast: true })).toMatchObject({
      isSent: true,
      unsure: [],
    });
    expect(after(unsure, { type: "gave up" })).toEqual(RESTING_PILL);
  });
});
