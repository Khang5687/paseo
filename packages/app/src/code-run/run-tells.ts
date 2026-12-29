import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import type { AgentRunTell, AgentRunTellRun } from "@getpaseo/protocol/run-tells/schemas";
import { useOptionalToast } from "@/contexts/toast-api-context";
import { useHostQuery } from "@/data/host-query";
import { useHostFeature, useHostFeatureAvailability } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { fenceHashOfKey } from "./run-key";
import type { CodeRunScope } from "./scope";
import type { CodeRunRecord } from "./store";

// "Tell the agent when it ends", the switch on the Run box. The chat's host keeps it and sends the
// message (docs/run-tells.md); the app only flips it and shows what the host says.

type Chat = Pick<CodeRunScope, "serverId" | "agentId">;

/** A flip the host has not answered yet, by run key. The card shows it at once. */
interface PendingTell {
  tell: boolean;
  runId: string | null;
  /** The host's last word when he flipped. A newer one is the answer, or a later flip elsewhere. */
  after: string | null;
}

export const usePendingRunTells = create<{ pending: Record<string, PendingTell> }>()(() => ({
  pending: {},
}));

function dropPending(runKey: string, only: PendingTell): void {
  usePendingRunTells.setState((state) => {
    const { [runKey]: dropped, ...pending } = state.pending;
    return dropped === only ? { pending } : state;
  });
}

/**
 * The host's word on one run, or on the block before its next run (`runId` null). The same run may
 * show under two blocks, its to-do's row and the chat's own: the newest word wins.
 */
function hostTell(
  tells: readonly AgentRunTell[] | undefined,
  block: string,
  runId: string | null,
): AgentRunTell | undefined {
  if (runId === null) return tells?.find((entry) => entry.block === block);
  return tells?.findLast((entry) => entry.runId === runId);
}

/** What the switch shows. `marked`: the block's own `tell=agent`, until he flips it himself. */
export function readRunTell(input: {
  tells: readonly AgentRunTell[] | undefined;
  pending: PendingTell | undefined;
  block: string;
  runId: string | null;
  marked: boolean;
}): { on: boolean; told: boolean } {
  const { tells, pending, block, runId, marked } = input;
  const host = hostTell(tells, block, runId);
  if (pending?.runId === runId && pending.after === (host?.at ?? null))
    return { on: pending.tell, told: false };
  // A run nobody spoke of is not watched, whatever its block says.
  return { on: host?.tell ?? (runId === null && marked), told: host?.told === true };
}

function readAgentRunTells(chat: Chat): readonly AgentRunTell[] | undefined {
  return useSessionStore.getState().sessions[chat.serverId]?.agents.get(chat.agentId)?.runTells;
}

export function useAgentRunTells(chat: Chat): readonly AgentRunTell[] | undefined {
  return useSessionStore(
    (state) => state.sessions[chat.serverId]?.agents.get(chat.agentId)?.runTells,
  );
}

export type RunTellOffer =
  /** The chat's host is older than the switch, so there is none. */
  | { kind: "none" }
  /** Asking the chat's host whether it reaches the run's. */
  | { kind: "asking" }
  | { kind: "offered" }
  /** The two hosts cannot talk about this run, so the agent would never hear. */
  | { kind: "blocked"; reason: "unreachable" | "outdated" };

/** Whether the chat's host can hear of a run that ends on `runServerId`. */
export function useRunTellOffer(chat: Chat, runServerId: string): RunTellOffer {
  const supported = useHostFeature(chat.serverId, "runTells");
  const runHostSupports = useHostFeatureAvailability(runServerId, "runTells");
  const elsewhere = runServerId !== chat.serverId;
  const directory = useHostQuery({
    serverId: chat.serverId,
    queryKey: ["run-tell-hosts", chat.serverId],
    read: (client) => client.listHosts(),
    enabled: supported && elsewhere,
    dataShape: "value",
    staleTimeMs: 10_000,
  });
  if (!supported) return { kind: "none" };
  if (!elsewhere) return { kind: "offered" };
  if (runHostSupports === false) return { kind: "blocked", reason: "outdated" };
  if (directory.isPending) return { kind: "asking" };
  const reached = directory.data?.hosts.some(
    (host) => host.serverId === runServerId && host.status === "online",
  );
  return reached ? { kind: "offered" } : { kind: "blocked", reason: "unreachable" };
}

interface FlipInput {
  chat: Chat;
  runKey: string;
  block: string;
  tell: boolean;
  run?: AgentRunTellRun;
}

/**
 * Tells the chat's host. The card shows the new state until the host's own word arrives with the
 * agent; a flip the host refuses goes back. Rejects then, so the caller can say it.
 */
export async function flipRunTell(input: FlipInput): Promise<void> {
  const { chat, runKey, block, tell, run } = input;
  const runId = run?.runId ?? null;
  const after = hostTell(readAgentRunTells(chat), block, runId)?.at ?? null;
  const pending: PendingTell = { tell, runId, after };
  usePendingRunTells.setState((state) => ({ pending: { ...state.pending, [runKey]: pending } }));
  try {
    const client = useSessionStore.getState().sessions[chat.serverId]?.client;
    if (!client) throw new Error("The chat's host is not connected");
    const state = await client.setAgentRunTell({ agentId: chat.agentId, block, tell, run });
    // The run ended first, so nothing changed on the agent and no update follows.
    if (state.tell !== tell) dropPending(runKey, pending);
  } catch (error) {
    dropPending(runKey, pending);
    throw error;
  }
}

/** The switch of one block's box: before its next run (`runId` null) or for the run it shows. */
export function useRunTell(input: {
  chat: Chat;
  runKey: string;
  block: string;
  runId: string | null;
  marked: boolean;
}): { on: boolean; told: boolean } {
  const { chat, runKey, ...rest } = input;
  const tells = useAgentRunTells(chat);
  const pending = usePendingRunTells((state) => state.pending[runKey]);
  return readRunTell({ tells, pending, ...rest });
}

/** The run as its host knows it. An edited run another device started keeps only its first words. */
export function tellRun(
  record: Pick<CodeRunRecord, "nonce" | "terminalId" | "command" | "edited">,
  runServerId: string,
  chat: Pick<CodeRunScope, "serverId">,
) {
  return {
    runId: record.nonce,
    terminalId: record.terminalId,
    ...(runServerId === chat.serverId ? {} : { serverId: runServerId }),
    ...(record.edited ? {} : { command: record.command }),
  };
}

/**
 * What a run that just opened calls, before its command is typed: with the switch on, the chat's
 * host watches from the start, so the app may close right after Run.
 */
export function useTellOnRun(input: {
  chat: Chat;
  runKey: string;
  runServerId: string;
  marked: boolean;
}): (run: Pick<CodeRunRecord, "terminalId" | "nonce" | "command">) => void {
  const { chat, runKey, runServerId, marked } = input;
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const offer = useRunTellOffer(chat, runServerId);
  const offered = offer.kind === "offered" || offer.kind === "asking";
  return useCallback(
    (opened) => {
      const block = fenceHashOfKey(runKey);
      const tells = readAgentRunTells(chat);
      const pending = usePendingRunTells.getState().pending[runKey];
      if (!offered || !readRunTell({ tells, pending, block, runId: null, marked }).on) return;
      const run = tellRun(opened, runServerId, chat);
      void flipRunTell({ chat, runKey, block, tell: true, run }).catch((error) => {
        console.error("Unable to have the agent told", error);
        toast?.error(t("codeRun.tell.failed"));
      });
    },
    [chat, marked, offered, runKey, runServerId, t, toast],
  );
}
