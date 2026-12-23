import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import { createLikelyNextBuilder, pickLikelyNextWorkspace } from "./likely-next-workspace";

const A = workspaceRef("host", "a");
const B = workspaceRef("host", "b");

type Waiting = Parameters<typeof pickLikelyNextWorkspace>[0]["sessions"][string]["workspaces"];
type Entry = Waiting extends ReadonlyMap<string, infer Value> ? Value : never;

function entry(minute: number, overrides: Partial<Entry> = {}): Entry {
  return {
    status: "attention",
    statusEnteredAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    archivingAt: null,
    background: false,
    ...overrides,
  };
}

describe("pickLikelyNextWorkspace", () => {
  it("picks the workspace that started to wait last, on any host", () => {
    const sessions = {
      host: { workspaces: new Map([["a", entry(1)]]) },
      other: {
        workspaces: new Map([
          ["b", entry(5, { status: "needs_input" })],
          ["c", entry(3)],
        ]),
      },
    };
    const pick = (canBuild: (workspace: WorkspaceRef) => boolean) =>
      pickLikelyNextWorkspace({ sessions, canBuild })?.key;
    expect(pick(() => true)).toBe("other:b");
    expect(pick(({ workspaceId }) => workspaceId !== "b")).toBe("other:c");
    expect(pick(() => false)).toBeUndefined();
  });

  it("leaves out what does not wait and what is not in the list", () => {
    const workspaces = new Map([
      ["running", entry(9, { status: "running" })],
      ["seen", entry(8, { status: "done" })],
      ["leaving", entry(7, { archivingAt: "2026-01-01T00:00:00Z" })],
      ["hidden", entry(6, { background: true })],
      ["undated", entry(5, { statusEnteredAt: null })],
    ]);
    expect(
      pickLikelyNextWorkspace({ sessions: { host: { workspaces } }, canBuild: () => true }),
    ).toBeNull();
  });
});

describe("createLikelyNextBuilder", () => {
  let guess: WorkspaceRef | null;
  let steps: (() => void)[];
  let shown: (string | null)[];

  beforeEach(() => {
    vi.useFakeTimers();
    guess = A;
    steps = [];
    shown = [];
  });
  afterEach(() => vi.useRealTimers());

  function create(prepare: () => Promise<void> = () => Promise.resolve()) {
    return createLikelyNextBuilder({
      pick: () => guess,
      prepare,
      show: (workspace) => shown.push(workspace?.key ?? null),
      whenQuiet(step) {
        steps.push(step);
        return () => {
          steps = steps.filter((other) => other !== step);
        };
      },
    });
  }
  async function quiet() {
    for (const step of steps.splice(0)) step();
    await vi.advanceTimersByTimeAsync(0);
  }

  it("builds only while the list is open and quiet, and gives an unfinished build up", async () => {
    const builder = create();
    builder.interrupt();
    expect(steps).toHaveLength(0);

    builder.setListOpen(true);
    builder.interrupt();
    expect(steps).toHaveLength(1);
    expect(shown).toEqual([]);

    await quiet();
    builder.interrupt();
    expect(shown).toEqual([A.key, null]);

    // The finger left the screen: it may start again, and a finished one stays.
    await quiet();
    builder.finished();
    builder.interrupt();
    await quiet();
    expect(shown).toEqual([A.key, null, A.key]);

    builder.setListOpen(false);
    expect(steps).toHaveLength(0);
    expect(shown).toHaveLength(3);
  });

  it("does not start when the finger came down while it read the history", async () => {
    const reading = Promise.withResolvers<void>();
    const builder = create(() => reading.promise);
    builder.setListOpen(true);
    await quiet();
    builder.setListOpen(false);
    reading.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual([]);
  });

  it("lets the old one go before it builds another, once per quiet moment", async () => {
    const builder = create();
    builder.setListOpen(true);
    await quiet();
    builder.finished();

    // Many chats finish while the list stays open.
    guess = B;
    await quiet();
    expect(shown).toEqual([A.key]);

    builder.setListOpen(true);
    await quiet();
    expect(shown).toEqual([A.key, null, B.key]);
  });

  it("lets go of the one the user opened, after ten minutes, and when memory is wanted", async () => {
    const builder = create();
    const build = async () => {
      builder.setListOpen(true);
      await quiet();
      builder.finished();
      shown = [];
    };
    await build();
    builder.opened(B);
    expect(shown).toEqual([]);
    builder.opened(A);
    expect(shown).toEqual([null]);

    await build();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(shown).toEqual([null]);

    await build();
    builder.drop({ isShort: false });
    expect(shown).toEqual([null]);

    await build();
    builder.drop({ isShort: true });
    builder.setListOpen(true);
    expect(steps).toHaveLength(0);
    expect(shown).toEqual([null]);
  });
});
