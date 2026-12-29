import { expect, test } from "vitest";
import { DiffStream } from "./stream.js";
import { DiffOpcode, type DiffBegin, type DiffFrame } from "@getpaseo/protocol/binary-frames/index";
import type { DiffState } from "./index.js";
const entry = {
  path: "a.ts",
  oldPath: null,
  change: "modified" as const,
  content: "text" as const,
  additions: 1,
  deletions: 0,
  body: true,
};
const begin = (revision: number, baseRevision = 0): DiffBegin => ({
  opcode: DiffOpcode.Begin,
  slot: 0,
  revision,
  baseRevision,
  baseSha: "a",
  headSha: "b",
  mergeBaseSha: "",
  entries: [entry],
});
const end = (revision: number) =>
  ({
    opcode: DiffOpcode.End,
    slot: 0,
    revision,
    diffTooLarge: false,
    omitted: [],
    error: null,
  }) as const;
const bodies = (revision: number, ...paths: string[]): DiffFrame => ({
  opcode: DiffOpcode.Bodies,
  slot: 0,
  revision,
  files: paths.map((path) => ({ path, hunks: [] })),
});
test("a first load publishes each file as it arrives and never mixes in a replaced revision", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state));
  const twoFiles = [entry, { ...entry, path: "b.ts" }];
  stream.receive({ ...begin(1), entries: twoFiles });
  stream.receive(bodies(1, "a.ts"));
  expect(states.at(-1)).toMatchObject({
    phase: "loading",
    entries: [{ path: "a.ts" }, { path: "b.ts" }],
    files: [{ path: "a.ts" }],
  });
  stream.receive({ ...begin(2), entries: twoFiles });
  stream.receive(bodies(1, "b.ts"));
  stream.receive(end(1));
  expect(states.at(-1)).toMatchObject({ phase: "loading", revision: 2, files: [] });
  stream.receive(bodies(2, "a.ts", "b.ts"));
  expect(states.at(-1)?.phase).toBe("loading");
  stream.receive(end(2));
  expect(states.at(-1)).toMatchObject({ phase: "ready", revision: 2 });
});
test("a stream that breaks after some files reports the error", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state));
  stream.receive({ ...begin(1), entries: [entry, { ...entry, path: "b.ts" }] });
  stream.receive(bodies(1, "a.ts"));
  stream.receive({ ...end(1), error: { code: "UNKNOWN", message: "git died" } });
  expect(states.at(-1)).toEqual({
    phase: "error",
    revision: 1,
    error: { code: "UNKNOWN", message: "git died" },
  });
});
test("publishes the initial tree, commits on End and buffers refreshes with stable equal files", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state));
  stream.receive(begin(1));
  expect(states[0]).toMatchObject({ phase: "loading", entries: [{ path: "a.ts" }] });
  stream.receive({
    opcode: DiffOpcode.Bodies,
    slot: 0,
    revision: 1,
    files: [{ path: "a.ts", hunks: [] }],
  });
  expect(states).toHaveLength(2);
  stream.receive(end(1));
  const ready = states[2];
  if (ready.phase !== "ready") throw new Error("Expected ready");
  stream.receive(begin(2, 1));
  stream.receive({
    opcode: DiffOpcode.Bodies,
    slot: 0,
    revision: 2,
    files: [{ path: "a.ts", hunks: [] }],
  });
  expect(states).toHaveLength(3);
  stream.receive(end(2));
  const refreshed = states[3];
  if (refreshed.phase !== "ready") throw new Error("Expected ready");
  expect(refreshed.files[0]).toBe(ready.files[0]);
});
test("superseded and stale frames cannot leave the client loading; End is authoritative", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((s) => states.push(s));
  stream.receive(begin(1));
  stream.receive(begin(2));
  stream.receive(end(1));
  expect(() => stream.receive(end(2))).toThrow(/Missing/);
  stream.receive(begin(3));
  stream.receive({ ...end(3), error: { code: "REF_NOT_FOUND", message: "gone" } });
  expect(states.at(-1)).toMatchObject({ phase: "error", error: { code: "REF_NOT_FOUND" } });
  stream.receive({ ...begin(4), entries: [] });
  stream.receive(end(4));
  expect(states.at(-1)).toMatchObject({ phase: "ready", files: [] });
});
test("unchanged entries retain hunks, omissions override cache, removed paths disappear", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((s) => states.push(s));
  stream.receive(begin(1));
  stream.receive({ ...end(1), omitted: ["a.ts"], diffTooLarge: true });
  stream.receive({ ...begin(2, 1), entries: [{ ...entry, body: false }] });
  stream.receive(end(2));
  expect(states.at(-1)).toMatchObject({ phase: "ready", files: [{ status: "too_large" }] });
  stream.receive({ ...begin(3, 2), entries: [] });
  stream.receive(end(3));
  expect(states.at(-1)).toMatchObject({ phase: "ready", files: [] });
});
test("a first-screen stream keeps a file until it changes, and stays a load that is not done", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state), true);
  const other = { ...entry, path: "b.ts", body: false };
  stream.receive({ ...begin(1), entries: [entry, other] });
  stream.receive(bodies(1, "a.ts"));
  stream.receive(end(1));
  expect(states.at(-1)).toMatchObject({ phase: "loading", files: [{ path: "a.ts" }] });

  const longer = { ...other, additions: 5 };
  stream.receive({ ...begin(2, 1), entries: [{ ...entry, body: false }, longer] });
  stream.receive(end(2));
  expect(states.at(-1)).toMatchObject({
    phase: "loading",
    entries: [{ path: "a.ts" }, { path: "b.ts", additions: 5 }],
    files: [{ path: "a.ts" }],
  });

  stream.receive({ ...begin(3, 2), entries: [entry, longer] });
  expect(states.at(-1)).toMatchObject({ phase: "loading", files: [] });
  stream.receive(bodies(3, "a.ts"));
  expect(states.at(-1)).toMatchObject({ phase: "loading", files: [{ path: "a.ts" }] });
});
test("a first-screen stream takes back the lines of a revision that never ended", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state), true);
  const line = (content: string) => ({
    oldStart: 1,
    oldCount: 0,
    newStart: 1,
    newCount: 1,
    lines: [{ type: "add" as const, content }],
  });
  const lines = (revision: number, content: string): DiffFrame => ({
    opcode: DiffOpcode.Bodies,
    slot: 0,
    revision,
    files: [{ path: "a.ts", hunks: [line(content)] }],
  });
  stream.receive(begin(1));
  stream.receive(lines(1, "before"));
  stream.receive(end(1));
  // An edit arrives, and is undone before its revision ends: the host sends the file no third time.
  stream.receive(begin(2, 1));
  stream.receive(lines(2, "edit"));
  stream.receive({ ...begin(3, 1), entries: [{ ...entry, body: false }] });
  stream.receive(end(3));
  expect(states.at(-1)).toMatchObject({
    phase: "loading",
    files: [{ path: "a.ts", hunks: [line("before")] }],
  });
});

test("a first-screen stream drops the lines of a file that became too large", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state), true);
  stream.receive(begin(1));
  stream.receive(bodies(1, "a.ts"));
  stream.receive(end(1));
  stream.receive({ ...begin(2, 1), entries: [{ ...entry, body: false }] });
  stream.receive({ ...end(2), omitted: ["a.ts"], diffTooLarge: true });
  expect(states.at(-1)).toMatchObject({ phase: "loading", files: [] });
});
test("a first-screen stream drops the lines of a file that became binary", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state), true);
  stream.receive(begin(1));
  stream.receive(bodies(1, "a.ts"));
  stream.receive(end(1));
  stream.receive({ ...begin(2, 1), entries: [{ ...entry, content: "binary", body: false }] });
  stream.receive(end(2));
  expect(states.at(-1)).toMatchObject({ phase: "loading", files: [] });
});
test("a first-screen stream shows no lines from before an error", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state), true);
  stream.receive(begin(1));
  stream.receive(bodies(1, "a.ts"));
  stream.receive(end(1));
  stream.receive({ ...begin(2, 1), entries: [{ ...entry, body: false }] });
  stream.receive({ ...end(2), error: { code: "UNKNOWN", message: "git died" } });
  expect(states.at(-1)).toMatchObject({ phase: "error" });
  stream.receive({ ...begin(3), entries: [{ ...entry, body: false }] });
  expect(states.at(-1)).toMatchObject({ phase: "loading", files: [] });
});
