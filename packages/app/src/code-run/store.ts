import { INTERRUPTED_EXIT_CODE } from "@getpaseo/protocol/command-run";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import type { HostRun } from "./host-runs";
import { codeRunKey } from "./run-key";

const CODE_RUN_STORAGE_KEY = "code-runs";
const CODE_RUN_STORE_VERSION = 2;
/** Runs remembered for reattaching. Older runs lose their card, not their terminal. */
const MAX_REMEMBERED_RUNS = 100;

const CodeRunRecordSchema = z.object({
  terminalId: z.string(),
  workspaceId: z.string(),
  command: z.string(),
  nonce: z.string(),
  startedAt: z.number(),
  exitCode: z.number().nullable(),
  /** Measured on the host's clock, so phone/host clock skew cannot distort it. */
  durationSeconds: z.number().nullable(),
  /** He pressed Ctrl-C on the card. The run goes on until its exit line shows. */
  stopped: z.boolean(),
  /** Another device started it: `startedAt` is then the host's clock. */
  adopted: z.boolean().optional(),
  /** Adopted, and edited before it ran: `command` is only its first words. */
  edited: z.boolean().optional(),
  /** The run's terminal opened in the chat's terminal drawer, not as a workspace tab. */
  inDrawer: z.boolean().optional(),
});

/** What survives an app restart: which terminal a fence's run lives in and how it ended. */
export type CodeRunRecord = z.infer<typeof CodeRunRecordSchema>;

const CodeRunPersistedStateSchema = z.object({
  records: z.record(z.string(), CodeRunRecordSchema),
});

type CodeRunPersistedState = z.infer<typeof CodeRunPersistedStateSchema>;

/** What the card knows only while it is on screen. Output is never written to storage. */
export type CodeRunLive =
  | { kind: "starting" }
  /** `workspaceError`: the host's reason it could not open the run's hidden workspace. */
  | { kind: "startFailed"; workspaceError?: string }
  /**
   * `screen`: `lines` is the screen a full-screen command drew, not its printed output.
   * `secretInput`: the host's pty reading of the capture; absent when it cannot tell.
   */
  | { kind: "output"; lines: string[]; screen?: boolean; secretInput?: boolean }
  | { kind: "terminalClosed"; lines: string[] };

interface CodeRunState extends CodeRunPersistedState {
  live: Record<string, CodeRunLive>;
  /** The runs in the drawer of each open chat, by `codeRunChatKey`, from the host's live list. */
  hostRuns: Record<string, readonly HostRun[]>;
}

/**
 * Version 1 kept the message and the code hash apart, and took a run for ended as soon as Ctrl-C
 * was pressed.
 */
export function migrateCodeRuns(
  state: CodeRunPersistedState,
  version: number,
): CodeRunPersistedState {
  if (version >= CODE_RUN_STORE_VERSION) return state;
  const records: CodeRunPersistedState["records"] = {};
  for (const [key, record] of Object.entries(state.records)) {
    const [serverId, agentId, messageKey, codeHash] = key.split("\u0000");
    if (codeHash === undefined) continue;
    records[codeRunKey(serverId, { agentId, messageKey }, codeHash)] =
      record.stopped && record.exitCode === null
        ? { ...record, exitCode: INTERRUPTED_EXIT_CODE }
        : record;
  }
  return { records };
}

export const useCodeRunStore = create<CodeRunState>()(
  persist(() => ({ records: {}, live: {}, hostRuns: {} }), {
    name: CODE_RUN_STORAGE_KEY,
    version: CODE_RUN_STORE_VERSION,
    migrate: (state, version) => migrateCodeRuns(state as CodeRunPersistedState, version),
    storage: createValidatedPersistStorage(AsyncStorage, CodeRunPersistedStateSchema),
    partialize: (state): CodeRunPersistedState => ({ records: state.records }),
  }),
);

export function setCodeRunLive(key: string, live: CodeRunLive): void {
  useCodeRunStore.setState((state) => ({ live: { ...state.live, [key]: live } }));
}

export function rememberCodeRun(key: string, record: CodeRunRecord): void {
  useCodeRunStore.setState((state) => {
    const entries = Object.entries({ ...state.records, [key]: record });
    entries.sort(([, left], [, right]) => right.startedAt - left.startedAt);
    return { records: Object.fromEntries(entries.slice(0, MAX_REMEMBERED_RUNS)) };
  });
}

export function updateCodeRun(
  key: string,
  patch: Pick<Partial<CodeRunRecord>, "exitCode" | "durationSeconds" | "stopped">,
): void {
  useCodeRunStore.setState((state) => {
    const record = state.records[key];
    if (!record) return state;
    return { records: { ...state.records, [key]: { ...record, ...patch } } };
  });
}

/** Forgets the card's run. Its terminal is gone, so the host's list may not bring it back. */
export function forgetCodeRun(key: string): void {
  useCodeRunStore.setState((state) => {
    const { [key]: record, ...records } = state.records;
    const { [key]: _live, ...live } = state.live;
    if (!record) return { records, live };
    const hostRuns = Object.fromEntries(
      Object.entries(state.hostRuns).map(([chat, runs]) => [
        chat,
        runs.filter((run) => run.terminalId !== record.terminalId),
      ]),
    );
    return { records, live, hostRuns };
  });
}

/** Null when the chat closes: its list is no longer live. */
export function setHostRuns(chatKey: string, runs: readonly HostRun[] | null): void {
  useCodeRunStore.setState((state) => {
    if (!state.hostRuns[chatKey]?.length && !runs?.length) return state;
    const { [chatKey]: _previous, ...hostRuns } = state.hostRuns;
    if (runs) hostRuns[chatKey] = runs;
    return { hostRuns };
  });
}
