import AsyncStorage from "@react-native-async-storage/async-storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerCodeRun, type CodeRunClient } from "./runner";
import { forgetCodeRun, rememberCodeRun, useCodeRunStore, type CodeRunRecord } from "./store";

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
