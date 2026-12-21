import { describe, expect, it } from "vitest";
import {
  alertAt,
  alertOnArrival,
  alertOnTouch,
  alertOnWaitingCount,
  alertSettlesAt,
  detectNewAsks,
  isAlertFlashing,
  type SeenWaits,
  type WaitingChatStamp,
} from "./alert";

const OPENED = 1_000_000;

function wait(key: string, waitingSince: number | null, asks: string[] = ["q1"]): WaitingChatStamp {
  return { key, waitingSince, asks };
}

function afterFirstLook(chats: WaitingChatStamp[]): SeenWaits {
  return detectNewAsks(new Map(), chats, OPENED).seen;
}

describe("detectNewAsks", () => {
  it("counts nothing on the first look at chats that waited before the board opened", () => {
    const result = detectNewAsks(
      new Map(),
      [wait("a", OPENED - 60_000), wait("b", OPENED - 1)],
      OPENED,
    );
    expect(result.arrived).toEqual([]);
  });

  it("counts a chat that starts to wait after the board opened", () => {
    const seen = afterFirstLook([wait("a", OPENED - 60_000)]);
    const result = detectNewAsks(
      seen,
      [wait("a", OPENED - 60_000), wait("b", OPENED + 5_000)],
      OPENED,
    );
    expect(result.arrived).toEqual(["b"]);
  });

  it("does not count a re-render with the same chats", () => {
    const chats = [wait("b", OPENED + 5_000)];
    const first = detectNewAsks(new Map(), chats, OPENED);
    expect(first.arrived).toEqual(["b"]);
    expect(detectNewAsks(first.seen, [wait("b", OPENED + 5_000)], OPENED).arrived).toEqual([]);
  });

  it("does not count a chat answered elsewhere: it only leaves", () => {
    const seen = afterFirstLook([wait("a", OPENED - 60_000), wait("b", OPENED - 30_000)]);
    expect(detectNewAsks(seen, [wait("a", OPENED - 60_000)], OPENED).arrived).toEqual([]);
  });

  it("does not count chats that come back after a reconnect with their old wait", () => {
    const seen = afterFirstLook([wait("a", OPENED + 10_000)]);
    const gone = detectNewAsks(seen, [], OPENED).seen;
    expect(detectNewAsks(gone, [wait("a", OPENED + 10_000)], OPENED).arrived).toEqual([]);
  });

  it("does not count a host that connects late with chats that waited before the board opened", () => {
    const seen = afterFirstLook([wait("a", OPENED - 1_000)]);
    const result = detectNewAsks(
      seen,
      [wait("a", OPENED - 1_000), wait("other-host", OPENED - 500_000)],
      OPENED,
    );
    expect(result.arrived).toEqual([]);
  });

  it("does not count a chat that ran after one answer and waits on the questions it still had", () => {
    const seen = afterFirstLook([wait("a", OPENED - 60_000, ["q1", "q2"])]);
    const again = detectNewAsks(seen, [wait("a", OPENED + 90_000, ["q2"])], OPENED);
    expect(again.arrived).toEqual([]);
  });

  it("counts a chat that waits again with a new question, or a new reply to read", () => {
    const seen = afterFirstLook([wait("a", OPENED - 60_000, ["q1"]), wait("b", OPENED - 1, [])]);
    const answered = detectNewAsks(seen, [], OPENED).seen;
    const again = detectNewAsks(
      answered,
      [wait("a", OPENED + 90_000, ["q1", "q3"]), wait("b", OPENED + 90_000, [])],
      OPENED,
    );
    expect(again.arrived).toEqual(["a", "b"]);
  });

  it("never counts a chat whose host gave no start time", () => {
    expect(detectNewAsks(new Map(), [wait("a", null)], OPENED).arrived).toEqual([]);
  });
});

describe("the wash timeline", () => {
  const SETTLE = 180_000;

  it("washes on arrival, settles to the edge after the settle time, and a touch ends it", () => {
    const wash = alertOnArrival(OPENED);
    expect(wash.phase).toBe("wash");
    expect(isAlertFlashing(wash)).toBe(true);
    expect(alertSettlesAt(wash, SETTLE)).toBe(OPENED + SETTLE);

    expect(alertAt(wash, OPENED + SETTLE - 1, SETTLE).phase).toBe("wash");
    const edge = alertAt(wash, OPENED + SETTLE, SETTLE);
    expect(edge.phase).toBe("edge");
    expect(isAlertFlashing(edge)).toBe(true);
    expect(alertSettlesAt(edge, SETTLE)).toBeNull();

    const touched = alertOnTouch();
    expect(touched.phase).toBe("none");
    expect(isAlertFlashing(touched)).toBe(false);
  });

  it("ends at once when touched during the wash", () => {
    expect(alertOnTouch().phase).toBe("none");
    expect(alertAt(alertOnTouch(), OPENED + SETTLE, SETTLE).phase).toBe("none");
  });

  it("settles after 20 s when the board is set to", () => {
    expect(alertAt(alertOnArrival(OPENED), OPENED + 20_000, 20_000).phase).toBe("edge");
  });

  it("ends when nothing is left waiting, and keeps going while something is", () => {
    const wash = alertOnArrival(OPENED);
    expect(alertOnWaitingCount(wash, 2)).toBe(wash);
    expect(alertOnWaitingCount(wash, 0).phase).toBe("none");
    expect(alertOnWaitingCount({ phase: "edge" }, 0).phase).toBe("none");
  });
});
