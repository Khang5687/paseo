import type { AgentRunTell } from "@getpaseo/protocol/run-tells/schemas";
import { describe, expect, it } from "vitest";
import { readRunTell } from "./run-tells";

const BLOCK = "b10cb10c";
const T1 = "2026-12-29T03:00:00.000Z";
const T2 = "2026-12-29T03:05:00.000Z";

const entry = (fields: Partial<AgentRunTell>): AgentRunTell => ({
  block: BLOCK,
  tell: true,
  at: T1,
  ...fields,
});
const read = (fields: Partial<Parameters<typeof readRunTell>[0]>) =>
  readRunTell({
    tells: undefined,
    pending: undefined,
    block: BLOCK,
    runId: null,
    marked: false,
    ...fields,
  });

describe("the switch on the Run box", () => {
  it("starts on only where the block asks for it, until he flips it himself", () => {
    expect(read({}).on).toBe(false);
    expect(read({ marked: true }).on).toBe(true);
    expect(read({ marked: true, tells: [entry({ tell: false })] }).on).toBe(false);
    expect(read({ marked: true, tells: [entry({ block: "another0", tell: false })] }).on).toBe(
      true,
    );
  });

  it("does not claim that a run nobody spoke of is watched", () => {
    expect(read({ marked: true, runId: "run-1" })).toEqual({ on: false, told: false });
  });

  it("knows a run under whichever block turned it on, newest word first", () => {
    const tells = [
      entry({ block: "todorow0", runId: "run-1", tell: true }),
      entry({ runId: "run-1", tell: false, at: T2 }),
    ];
    expect(read({ tells, block: "todorow0", runId: "run-1" }).on).toBe(false);
    expect(read({ tells: [entry({ runId: "run-1", told: true })], runId: "run-1" })).toEqual({
      on: true,
      told: true,
    });
  });

  it("shows a flip at once, until the host's own word is newer", () => {
    const pending = { tell: false, runId: "run-1", after: T1 };
    const before = entry({ runId: "run-1" });
    expect(read({ tells: [before], pending, runId: "run-1" }).on).toBe(false);
    // Another device flipped it back after this one.
    expect(read({ tells: [{ ...before, at: T2 }], pending, runId: "run-1" }).on).toBe(true);
    // A flip for one run says nothing about the next.
    expect(read({ pending, runId: "run-2" }).on).toBe(false);
    expect(read({ pending, marked: true }).on).toBe(true);
  });
});
