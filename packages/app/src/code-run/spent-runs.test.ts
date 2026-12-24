import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  record,
} from "fast-check";
import { describe, expect, it } from "vitest";
import type { CodeRunClient } from "./runner";
import { closeSpentRuns, isUntouchedSince, KEPT_CLEAN_RUNS, spentRuns } from "./spent-runs";
import type { CodeRunRecord } from "./store";

const CHAT = "host-a\u0000agent-1";
const PROMPT = "me@host app %";

function run(index: number, exitCode: number | null): CodeRunRecord {
  return {
    terminalId: `term-${index}`,
    workspaceId: "ws-1",
    command: "npm test",
    nonce: `paseo-run-${index}`,
    startedAt: index,
    exitCode,
    durationSeconds: null,
    stopped: false,
    inDrawer: true,
  };
}

describe("isUntouchedSince", () => {
  const end = "[exit 0 1730000003] paseo-run-1";
  const fresh = ["Welcome to Ubuntu", "~/app", "❯", ""];
  it.each([
    ["the same prompt", ["ok", "", end, "~/app", "❯", ""], true],
    ["a typed word", ["ok", "", end, "~/app", "❯ ls"], false],
    ["another command", ["ok", "", end, "~/app", "❯ ls", "a.txt", "~/app", "❯"], false],
    ["a changed prompt", ["ok", "", end, "~/other", "❯"], false],
    ["no prompt yet", ["ok", "", end, ""], false],
    ["a run that has not ended", ["ok", "~/app", "❯"], false],
  ])("%s", (_name, tail, untouched) => {
    expect(isUntouchedSince("paseo-run-1", tail, fresh)).toBe(untouched);
  });
});

interface FinishedRun {
  exitCode: number | null;
  used: boolean;
  shown: boolean;
}

/** A host with one terminal per run; `closed` fills with the ones it was asked to close. */
function hostOf(cases: readonly FinishedRun[], runs: readonly CodeRunRecord[], closed: string[]) {
  const listTerminals = async () => ({
    terminals: runs.map((entry) => ({ id: entry.terminalId })),
  });
  const captureTerminal = async (terminalId: string) => {
    const index = runs.findIndex((entry) => entry.terminalId === terminalId);
    const { nonce, exitCode } = runs[index];
    const after = cases[index].used ? [`${PROMPT} git status`] : [PROMPT];
    return { lines: ["ok", `[exit ${exitCode} 9] ${nonce}`, ...after] };
  };
  const killTerminal = async (terminalId: string) => {
    closed.push(terminalId);
  };
  return { listTerminals, captureTerminal, killTerminal } as unknown as CodeRunClient;
}

async function expectOnlySpentClosed(cases: readonly FinishedRun[]): Promise<void> {
  const runs = cases.map((entry, index) => run(index, entry.exitCode));
  const shown = cases.findIndex((entry) => entry.shown);
  const closed: string[] = [];
  const records = Object.fromEntries(runs.map((entry, index) => [`${CHAT}\u0000${index}`, entry]));
  await closeSpentRuns({
    client: hostOf(cases, runs, closed),
    runs: spentRuns(records, CHAT, null),
    workspaceId: "ws-1",
    freshScreen: [PROMPT],
    shownTerminalId: shown === -1 ? null : `term-${shown}`,
  });
  const clean = cases.flatMap((entry, index) => (entry.exitCode === 0 ? [index] : []));
  const expected = clean
    .slice(0, Math.max(0, clean.length - KEPT_CLEAN_RUNS))
    .filter((index) => !cases[index].used && index !== shown)
    .map((index) => `term-${index}`);
  expect(closed.sort()).toEqual(expected.sort());
}

describe("closing finished runs", () => {
  it("rule: old clean runs close by themselves, and a terminal that runs, failed, is shown or was used never does", async () => {
    await assertProperty(
      asyncProperty(
        array(
          record({
            exitCode: constantFrom(0, 0, 0, 0, 1, 130, null),
            used: boolean(),
            shown: boolean(),
          }),
          { maxLength: 12 },
        ),
        expectOnlySpentClosed,
      ),
    );
  });

  it("closes the run a re-run replaces, failed or not, but not while it still goes on", () => {
    const failed = run(1, 2);
    expect(spentRuns({ [`${CHAT}\u00001`]: failed }, CHAT, failed)).toEqual([failed]);
    const going = run(1, null);
    expect(spentRuns({ [`${CHAT}\u00001`]: going }, CHAT, going)).toEqual([]);
  });

  it("counts only this chat's own drawer", () => {
    const records = Object.fromEntries(
      [0, 1, 2, 3, 4].map((index) => [`host-a\u0000other\u0000${index}`, run(index, 0)]),
    );
    expect(spentRuns(records, CHAT, null)).toEqual([]);
  });
});
