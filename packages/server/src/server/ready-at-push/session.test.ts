import { readFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { ReadyAtPushSession } from "./session.js";

let home = "";
beforeEach(() => {
  home = createTempDirSync("paseo-ready-at-push-");
});
afterEach(() => removeTempDirSync(home));

const entry = {
  id: "a",
  agentId: "agent",
  device: "phone",
  at: 1,
  outcome: "ready",
  charging: false,
};
const request = (requestId: string, entries: (typeof entry)[]) => ({
  type: "ready_at_push.record.request" as const,
  requestId,
  entries,
});

it("adds the entries of a phone to the log, one a line", async () => {
  const emit = vi.fn();
  const session = new ReadyAtPushSession({
    emit,
    paseoHome: home,
    logger: pino({ level: "silent" }),
  });
  await session.dispatch(request("1", [entry]));
  await session.dispatch(
    request("2", [
      { ...entry, outcome: "opened" },
      { ...entry, id: "b" },
    ]),
  );
  const lines = readFileSync(path.join(home, "ready-at-push.jsonl"), "utf8").trimEnd().split("\n");
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    entry,
    { ...entry, outcome: "opened" },
    { ...entry, id: "b" },
  ]);
  expect(emit).toHaveBeenLastCalledWith(
    { type: "ready_at_push.record.response", payload: { requestId: "2", error: null } },
    undefined,
  );
});

it("tells the phone when the log cannot be written, so that it sends the entries again", async () => {
  const emit = vi.fn();
  const session = new ReadyAtPushSession({
    emit,
    paseoHome: path.join(home, "gone"),
    logger: pino({ level: "silent" }),
  });
  await session.dispatch(request("1", [entry]));
  expect(emit.mock.calls[0][0].payload.error).toContain("ENOENT");
});
