import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  record as recordOf,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerCodeRun,
  closeCodeRun,
  interruptCodeRun,
  isCodeRunLive,
  observeCodeRun,
  startCodeRun,
  type CodeRunClient,
} from "./runner";
import { codeRunKey } from "./run-key";
import { parseRunName } from "./run-name";
import {
  forgetCodeRun,
  rememberCodeRun,
  setCodeRunLive,
  useCodeRunStore,
  type CodeRunRecord,
} from "./store";

const RECORD: CodeRunRecord = {
  terminalId: "term-1",
  workspaceId: "ws-1",
  command: "agent-vault add vault-test",
  nonce: "paseo-run-abc123",
  startedAt: 1,
  exitCode: null,
  durationSeconds: null,
  stopped: false,
};

function recordingClient() {
  const sent: string[] = [];
  const client = {
    sendTerminalInput: (terminalId: string, message: { type: "input"; data: string }) => {
      expect(terminalId).toBe(RECORD.terminalId);
      sent.push(message.data);
    },
  } as unknown as CodeRunClient;
  return { client, sent };
}

/** A host with one terminal: `print` adds lines to its screen, as the shell or the command does. */
function fakeHost() {
  const lines = ["PROMPT>"];
  const listeners = new Set<(event: { type: "output"; data: Uint8Array }) => void>();
  const sent: string[] = [];
  const created: string[] = [];
  const client = {
    createTerminal: async (_cwd: string, name: string) => {
      created.push(name);
      return { terminal: { id: `term-${created.length}`, name } };
    },
    observeTerminal: (
      _id: string,
      listener: (event: { type: "output"; data: Uint8Array }) => void,
    ) => {
      listeners.add(listener);
      return {
        ready: Promise.resolve(),
        subscribe: () => () => {},
        release: async () => void listeners.delete(listener),
      };
    },
    captureTerminal: async () => ({ lines: [...lines], totalLines: 24 }),
    sendTerminalInput: (_id: string, message: { data: string }) => void sent.push(message.data),
    killTerminal: async () => {},
    listTerminals: async () => ({ terminals: [] }),
  } as unknown as CodeRunClient;
  const print = (...added: string[]) => {
    lines.push(...added);
    for (const listener of listeners) listener({ type: "output", data: new Uint8Array([1]) });
  };
  return { client, sent, created, print };
}

describe("a run's end", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    forgetCodeRun("run-1");
  });

  it("rule: a run counts as running until its own exit line, however often he presses Ctrl-C", async () => {
    await assertProperty(
      asyncProperty(
        array(constantFrom("ctrl-c", "print"), { maxLength: 6 }),
        constantFrom(0, 1, 130),
        async (steps, exitCode) => {
          const host = fakeHost();
          rememberCodeRun("run-1", { ...RECORD, startedAt: Date.now() });
          host.print(`[start 100] ${RECORD.nonce}`);
          const ends: number[] = [];
          const stop = observeCodeRun({
            client: host.client,
            key: "run-1",
            record: { ...RECORD, startedAt: Date.now() },
            liveRestore: false,
            onFinish: (end) => void ends.push(end.exitCode),
          });
          const read = () => {
            const { records, live } = useCodeRunStore.getState();
            return isCodeRunLive(records["run-1"], live["run-1"]);
          };
          for (const step of steps) {
            if (step === "ctrl-c") {
              interruptCodeRun(host.client, "run-1", useCodeRunStore.getState().records["run-1"]);
            } else {
              host.print("cleaning up");
            }
            await vi.advanceTimersByTimeAsync(200);
            expect(read()).toBe(true);
          }
          host.print("", `[exit ${exitCode} 103] ${RECORD.nonce}`, "PROMPT>");
          await vi.advanceTimersByTimeAsync(200);
          expect(read()).toBe(false);
          expect(ends).toEqual([exitCode]);
          expect(useCodeRunStore.getState().records["run-1"].exitCode).toBe(exitCode);
          stop();
        },
      ),
      { numRuns: 40 },
    );
  });

  it("tells a run that had ended before this device looked from one it watched", async () => {
    const host = fakeHost();
    rememberCodeRun("run-1", RECORD);
    host.print(`[start 100] ${RECORD.nonce}`, "ok", "", `[exit 0 103] ${RECORD.nonce}`);
    const onFinish = vi.fn();
    observeCodeRun({
      client: host.client,
      key: "run-1",
      record: RECORD,
      liveRestore: false,
      onFinish,
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(onFinish).toHaveBeenCalledExactlyOnceWith({
      exitCode: 0,
      lines: ["ok"],
      watched: false,
    });
  });

  it("opens a new terminal for a re-run, under a name other devices can read", async () => {
    const host = fakeHost();
    const key = codeRunKey("host-a", { agentId: "agent-1", messageKey: "msg-1" }, "h1");
    const place = {
      serverId: "host-a",
      hostLabel: "omen",
      cwd: "/repo",
      workspaceId: "ws-1",
      drawerAgentId: "agent-1",
    } as unknown as Parameters<typeof startCodeRun>[0]["place"];
    const input = {
      client: host.client,
      place,
      key,
      command: "npm test",
      shownTerminalId: null,
    };
    for (let count = 0; count < 2; count += 1) {
      const started = startCodeRun(input);
      await vi.advanceTimersByTimeAsync(10);
      await started;
    }
    expect(host.created).toHaveLength(2);
    const record = useCodeRunStore.getState().records[key];
    expect(record).toMatchObject({ terminalId: "term-2", exitCode: null, inDrawer: true });
    expect(parseRunName(host.created[1])).toMatchObject({ label: "npm test", nonce: record.nonce });
  });
});

describe("closeCodeRun", () => {
  afterEach(() => forgetCodeRun("run-1"));

  it("rule: the X ends a job that still runs only after he says yes", async () => {
    await assertProperty(
      asyncProperty(
        recordOf({
          exitCode: constantFrom(null, null, 0, 1, 130),
          stopped: boolean(),
          terminalClosed: boolean(),
          yes: boolean(),
          durationSeconds: integer({ min: 0, max: 9 }),
        }),
        async ({ yes, terminalClosed, ...state }) => {
          rememberCodeRun("run-1", { ...RECORD, ...state });
          if (terminalClosed) setCodeRunLive("run-1", { kind: "terminalClosed", lines: [] });
          let asked = 0;
          const killed: string[] = [];
          const closed = await closeCodeRun({
            client: {
              killTerminal: async (id: string) => void killed.push(id),
            } as unknown as CodeRunClient,
            key: "run-1",
            confirmStop: async () => {
              asked += 1;
              return yes;
            },
          });
          const running = state.exitCode === null && !terminalClosed;
          expect(asked).toBe(running ? 1 : 0);
          expect(closed).toBe(!running || yes);
          expect(killed).toEqual(closed && !terminalClosed ? [RECORD.terminalId] : []);
          expect(useCodeRunStore.getState().records["run-1"] === undefined).toBe(closed);
          forgetCodeRun("run-1");
        },
      ),
    );
  });
});

describe("answerCodeRun", () => {
  afterEach(() => forgetCodeRun("run-1"));

  it("sends one line with its Enter", () => {
    const { client, sent } = recordingClient();
    answerCodeRun(client, RECORD, "example.com");
    expect(sent).toEqual(["example.com\r"]);
  });

  it("sends every line with its own Enter, the last one too", () => {
    const { client, sent } = recordingClient();
    answerCodeRun(client, RECORD, "first note\nsecond note\n");
    expect(sent).toEqual(["first note\rsecond note\r\r"]);
  });

  it("counts a pasted Windows line break as one break", () => {
    const { client, sent } = recordingClient();
    answerCodeRun(client, RECORD, "one\r\ntwo\r\n\r\nthree");
    expect(sent).toEqual(["one\rtwo\r\rthree\r"]);
  });

  it("sends a bare Enter for an empty answer", () => {
    const { client, sent } = recordingClient();
    answerCodeRun(client, RECORD, "");
    expect(sent).toEqual(["\r"]);
  });

  it("keeps no copy of the answer in the run store or on the device", async () => {
    const secret = "hunter2-secret\nsecond-line";
    rememberCodeRun("run-1", RECORD);
    const { client } = recordingClient();
    answerCodeRun(client, RECORD, secret);
    // The record's write is the store's last write; once it lands, any copy of the answer would too.
    await vi.waitFor(async () => expect(await AsyncStorage.getAllKeys()).toContain("code-runs"));

    expect(JSON.stringify(useCodeRunStore.getState())).not.toContain("hunter2");
    const stored = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
    expect(JSON.stringify(stored)).not.toContain("hunter2");
  });
});
