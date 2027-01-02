import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ListTerminalsResponse } from "@getpaseo/protocol/messages";
import { commandHash, parseRunName, type RunName } from "@getpaseo/protocol/command-run";
import { rememberCodeRun, useCodeRunStore } from "./store";

type ListedTerminal = ListTerminalsResponse["payload"]["terminals"][number];

export type HostRunClient = Pick<DaemonClient, "listTerminals">;

/** A run found in the host's terminal list, whichever device started it. */
export interface HostRun extends RunName {
  terminalId: string;
  workspaceId: string;
  /** The host's clock. */
  createdAt: number;
  inDrawer: boolean;
}

export function readHostRuns(
  terminals: readonly ListedTerminal[],
  /** Where the list came from: an older host's entries do not repeat it. */
  workspaceId: string,
): HostRun[] {
  return terminals.flatMap((terminal) => {
    const name = parseRunName(terminal.name);
    const createdAt = Date.parse(terminal.createdAt ?? "");
    if (!name || Number.isNaN(createdAt)) return [];
    return [
      {
        ...name,
        terminalId: terminal.id,
        workspaceId: terminal.workspaceId ?? workspaceId,
        createdAt,
        inDrawer: terminal.ownerAgentId !== undefined,
      },
    ];
  });
}

export interface WantedRun {
  fenceHash: string;
  commandHash: string;
  /**
   * When the chat first listed the to-do that asks for this command, else null. A run of the same
   * command since then answers the to-do, from whichever block it was started.
   */
  askedAt: number | null;
}

/** The newest run of one block. */
export function pickHostRun(runs: readonly HostRun[], wanted: WantedRun): HostRun | null {
  let newest: HostRun | null = null;
  for (const run of runs) {
    const matches =
      run.fenceHash === wanted.fenceHash ||
      (wanted.askedAt !== null &&
        run.commandHash === wanted.commandHash &&
        run.createdAt >= wanted.askedAt);
    if (matches && (!newest || run.createdAt > newest.createdAt)) newest = run;
  }
  return newest;
}

/**
 * Takes over a run another device started, so its card shows here too. This device's own newer
 * run stays, and so does one it is starting right now.
 */
export function adoptHostRun(key: string, run: HostRun, command: string): void {
  const { records, live } = useCodeRunStore.getState();
  const known = records[key];
  if (live[key]?.kind === "starting") return;
  if (known && (known.terminalId === run.terminalId || known.startedAt >= run.createdAt)) return;
  const edited = run.commandHash !== commandHash(command);
  rememberCodeRun(key, {
    terminalId: run.terminalId,
    workspaceId: run.workspaceId,
    command: edited ? run.label : command,
    nonce: run.nonce,
    startedAt: run.createdAt,
    exitCode: null,
    durationSeconds: null,
    stopped: false,
    adopted: true,
    ...(edited ? { edited: true } : {}),
    ...(run.inDrawer ? { inDrawer: true } : {}),
  });
}
