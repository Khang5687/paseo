import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  property,
  record,
  shuffledSubarray,
} from "fast-check";
import { beforeEach, describe, expect, it } from "vitest";
import type { ListTerminalsResponse } from "@getpaseo/protocol/messages";
import {
  commandHash,
  formatRunName,
  hashCode,
  parseRunName,
  terminalNameLabel,
} from "@getpaseo/protocol/command-run";
import { adoptHostRun, pickHostRun, readHostRuns } from "./host-runs";
import { codeRunKey, fenceHashOfKey } from "./run-key";
import {
  migrateCodeRuns,
  rememberCodeRun,
  setCodeRunLive,
  useCodeRunStore,
  type CodeRunRecord,
} from "./store";

type ListedTerminal = ListTerminalsResponse["payload"]["terminals"][number];

const WORKSPACE = "ws-1";
const CODE = "npm test";
const KEY = codeRunKey("host-a", { agentId: "agent-1", messageKey: "msg-1" }, hashCode(CODE));
const WANTED = { fenceHash: fenceHashOfKey(KEY), commandHash: commandHash(CODE), askedAt: null };

function runTerminal(input: { id: number; minute: number; messageKey: string }): ListedTerminal {
  const key = codeRunKey(
    "host-a",
    { agentId: "agent-1", messageKey: input.messageKey },
    hashCode(CODE),
  );
  return {
    id: `term-${input.id}`,
    name: formatRunName(CODE, fenceHashOfKey(key), `paseo-run-n${input.id}`),
    cwd: "/repo",
    ownerAgentId: "agent-1",
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, input.minute)).toISOString(),
  };
}

beforeEach(() => useCodeRunStore.setState({ records: {}, live: {}, hostRuns: {} }));

describe("a run's name", () => {
  it("carries the run to another device and shows only the command", () => {
    const name = formatRunName("# tidy\nnpm run\ttest\nls", WANTED.fenceHash, "paseo-run-x1y2");
    expect(terminalNameLabel(name)).toBe("npm run test");
    expect(parseRunName(name)).toEqual({
      label: "npm run test",
      fenceHash: WANTED.fenceHash,
      commandHash: commandHash("# tidy\nnpm run\ttest\nls"),
      nonce: "paseo-run-x1y2",
    });
    expect(parseRunName("Terminal 3")).toBeNull();
    const long = formatRunName(`echo ${"x".repeat(60)}`, WANTED.fenceHash, "paseo-run-x1y2");
    expect(terminalNameLabel(long)).toHaveLength(40);
  });
});

function expectNewestShown(terminals: ListedTerminal[], seenBefore: ListedTerminal[]): void {
  useCodeRunStore.setState({ records: {}, live: {}, hostRuns: {} });
  for (const list of [...seenBefore.map((terminal) => [terminal]), terminals]) {
    const found = pickHostRun(readHostRuns(list, WORKSPACE), WANTED);
    if (found) adoptHostRun(KEY, found, CODE);
  }
  const own = terminals.filter(
    (terminal) => parseRunName(terminal.name)?.fenceHash === WANTED.fenceHash,
  );
  const newest = Math.max(...own.map((terminal) => Date.parse(terminal.createdAt ?? "")));
  const shown = useCodeRunStore.getState().records[KEY];
  expect(shown?.startedAt).toBe(own.length > 0 ? newest : undefined);
}

function terminalsOf(runs: readonly { minute: number; messageKey: string }[]) {
  const terminals = runs.map((run, id) => runTerminal({ ...run, id }));
  // `seenBefore`: the runs this device heard of, in any order.
  return record({ terminals: constantFrom(terminals), seenBefore: shuffledSubarray(terminals) });
}

describe("runs another device started", () => {
  it("rule: every device shows the newest run of a block, whichever device started it", () => {
    assertProperty(
      property(
        array(
          record({
            minute: integer({ min: 0, max: 50 }),
            messageKey: constantFrom("msg-1", "msg-2"),
          }),
          {
            minLength: 1,
            maxLength: 6,
          },
        ).chain(terminalsOf),
        ({ terminals, seenBefore }) => expectNewestShown(terminals, seenBefore),
      ),
    );
  });

  it("shows a run started from another place only when the chat asks for its command", () => {
    const runs = readHostRuns(
      [runTerminal({ id: 1, minute: 5, messageKey: "todo:t1" })],
      WORKSPACE,
    );
    const minute = (value: number) => Date.UTC(2026, 0, 1, 0, value);
    expect(pickHostRun(runs, WANTED)).toBeNull();
    expect(pickHostRun(runs, { ...WANTED, askedAt: minute(4) })?.terminalId).toBe("term-1");
    // An earlier to-do with the same command.
    expect(pickHostRun(runs, { ...WANTED, askedAt: minute(6) })).toBeNull();
  });

  it("does not offer to repeat a command it knows only the first words of", () => {
    const [run] = readHostRuns(
      [
        {
          ...runTerminal({ id: 1, minute: 5, messageKey: "msg-1" }),
          name: formatRunName("npm test -- --long", WANTED.fenceHash, "paseo-run-z"),
        },
      ],
      WORKSPACE,
    );
    adoptHostRun(KEY, run, CODE);
    expect(useCodeRunStore.getState().records[KEY]).toMatchObject({
      command: "npm test -- --long",
      adopted: true,
      edited: true,
    });
  });

  it("leaves a run this device is starting alone", () => {
    setCodeRunLive(KEY, { kind: "starting" });
    const [run] = readHostRuns([runTerminal({ id: 1, minute: 5, messageKey: "msg-1" })], WORKSPACE);
    adoptHostRun(KEY, run, CODE);
    expect(useCodeRunStore.getState().records[KEY]).toBeUndefined();
  });
});

describe("runs saved by an older app", () => {
  it("keep their cards, and a stopped one stays stopped", () => {
    const old: CodeRunRecord = {
      terminalId: "term-1",
      workspaceId: WORKSPACE,
      command: CODE,
      nonce: "paseo-run-old",
      startedAt: 1,
      exitCode: null,
      durationSeconds: null,
      stopped: true,
    };
    const oldKey = ["host-a", "agent-1", "msg-1", hashCode(CODE)].join("\u0000");
    rememberCodeRun(oldKey, old);
    const { records } = migrateCodeRuns({ records: { [oldKey]: old } }, 1);
    expect(records).toEqual({ [KEY]: { ...old, exitCode: 130 } });
  });
});
