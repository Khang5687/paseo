import { useEffect } from "react";
import { create } from "zustand";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  AgentPermissionDraft,
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import equal from "fast-deep-equal";
import type { ToastApi } from "@/components/toast-host";
import { useToast } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { deliverPermissionAnswer, type PermissionAnswerClient } from "./permission-delivery";

/**
 * His answer to a pending request, until the host took it. It lives here and not in the card, so
 * it still goes out after he left the chat, and every place that shows the request says the same.
 */
export interface PermissionAnswer {
  status: "sending" | "waiting" | "failed";
  /** What he gave, for the card to show, also one drawn after he left the chat. */
  given: GivenAnswer;
  /** Nothing left this device yet, so Cancel really takes it back. */
  canCancel: boolean;
}

/** The button he tapped, or what he picked and typed in a box of questions. */
export type GivenAnswer =
  | { kind: "action"; actionId: string }
  | { kind: "questions"; action: "submit" | "dismiss"; picks: AgentPermissionDraft };

export interface PermissionTarget {
  serverId: string;
  agentId: string;
  request: AgentPermissionRequest;
}

const usePermissionAnswers = create<{ answers: Record<string, PermissionAnswer> }>(() => ({
  answers: {},
}));
const cancels = new Map<string, () => void>();
let appToast: ToastApi | null = null;

// As the call has waited until now for a host that is connected.
const HOST_REPLY_TIMEOUT_MS = 15_000;
const LOOK_AGAIN_MS = 2_000;

function keyOf({ serverId, agentId, request }: PermissionTarget): string {
  return JSON.stringify([serverId, agentId, request.id]);
}

/** An agent can ask again under the same id, with another command. */
function isSameRequest(a: AgentPermissionRequest, b: AgentPermissionRequest): boolean {
  return a.id === b.id && a.title === b.title && equal(a.input, b.input);
}

function hostLabel(serverId: string): string {
  const hosts = getHostRuntimeStore().getHosts();
  return hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
}

function setAnswer(key: string, answer: PermissionAnswer | null): void {
  usePermissionAnswers.setState(({ answers }) => {
    const { [key]: _previous, ...rest } = answers;
    return { answers: answer ? { ...rest, [key]: answer } : rest };
  });
}

function toAnswerClient(client: DaemonClient, target: PermissionTarget): PermissionAnswerClient {
  const { agentId, request } = target;
  return {
    respond: (response) =>
      client.respondToPermissionAndWait(agentId, request.id, response, HOST_REPLY_TIMEOUT_MS),
    isOpen: async () => {
      const result = await client.fetchAgent({ agentId, timeout: HOST_REPLY_TIMEOUT_MS });
      return result?.agent.pendingPermissions.some((open) => isSameRequest(open, request)) ?? false;
    },
  };
}

function connectedClient(target: PermissionTarget): PermissionAnswerClient | null {
  const client = getHostRuntimeStore().getClient(target.serverId);
  return client?.isConnected ? toAnswerClient(client, target) : null;
}

/** Waits as long as the app is open: whether the answer still counts is the host's to say. */
function waitForClient(
  target: PermissionTarget,
  cancelled: AbortSignal,
): Promise<PermissionAnswerClient | null> {
  const current = connectedClient(target);
  if (cancelled.aborted || current) return Promise.resolve(cancelled.aborted ? null : current);
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  return new Promise((resolve) => {
    const finish = (client: PermissionAnswerClient | null) => {
      unsubscribe();
      cancelled.removeEventListener("abort", handleCancel);
      resolve(client);
    };
    const handleCancel = () => finish(null);
    const unsubscribe = getHostRuntimeStore().subscribe(target.serverId, () => {
      const client = connectedClient(target);
      if (client) finish(client);
    });
    cancelled.addEventListener("abort", handleCancel);
  });
}

/** Sends his answer, now or once the host is back. A second tap on the same request does nothing. */
export async function answerPermission(
  target: PermissionTarget,
  response: AgentPermissionResponse,
  given: GivenAnswer,
): Promise<void> {
  const key = keyOf(target);
  if (cancels.has(key)) return;
  const abort = new AbortController();
  cancels.set(key, () => abort.abort());
  setAnswer(key, { status: "sending", given, canCancel: false });
  try {
    const delivery = await deliverPermissionAnswer(response, {
      connectedClient: () => connectedClient(target),
      waitForClient: async () => {
        const client = await waitForClient(target, abort.signal);
        if (client) setAnswer(key, { status: "sending", given, canCancel: false });
        return client;
      },
      onWaiting: ({ mayHaveArrived }) =>
        setAnswer(key, { status: "waiting", given, canCancel: !mayHaveArrived }),
      pause: () => new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS)),
    });
    setAnswer(key, null);
    // The request is gone and its card with it, so the word goes where he is now.
    const host = hostLabel(target.serverId);
    if (delivery === "closed") {
      appToast?.error(i18n.t("agentStream.permission.closedBeforeSent", { host }));
    } else if (delivery === "unsure") {
      appToast?.error(i18n.t("agentStream.permission.closedUnsure", { host }));
    }
  } catch (error) {
    console.error("[permission] Failed to respond to permission:", error);
    setAnswer(key, { status: "failed", given, canCancel: false });
  } finally {
    cancels.delete(key);
  }
}

/** Takes back an answer that still waits for its host. */
export function cancelPermissionAnswer(target: PermissionTarget): void {
  cancels.get(keyOf(target))?.();
}

export function usePermissionAnswerState(target: PermissionTarget): PermissionAnswer | null {
  const key = keyOf(target);
  return usePermissionAnswers((state) => state.answers[key] ?? null);
}

/** Says that an answer came too late. Mounted once, under the app's toast provider. */
export function PermissionAnswerToasts(): null {
  const toast = useToast();
  useEffect(() => {
    appToast = toast;
    return () => {
      appToast = null;
    };
  }, [toast]);
  return null;
}
