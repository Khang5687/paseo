import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { resolveEffectiveModel } from "@/provider-selection/resolve-agent-form";

/** What Create does that the form does not show, said above the message box. */
export type CreateNotice =
  /** The request is out and the host is away: the chat starts once it is back. */
  | { kind: "waitsForHost" }
  /** The chosen program cannot run on this host, so there is nothing to create the chat with. */
  | { kind: "providerGone"; provider: string }
  /** The model he used last is no longer offered, and another one took its place. */
  | { kind: "modelGone"; model: string; used: string };

export interface CreateNoticeInput {
  isPending: boolean;
  isConnected: boolean;
  provider: string | null;
  /** What the host reports about its providers; empty until it has. */
  entries: readonly ProviderSnapshotEntry[] | undefined;
  /** The chosen provider's models on this host; empty until it has reported them. */
  models: AgentModelDefinition[];
  /** The model the chat gets. */
  usedModelId: string;
  /** The model he used last with this provider; null where another choice stands above it. */
  lastModelId: string | null;
}

/** One line at a time: the one that keeps the chat from starting comes first. */
export function resolveCreateNotice(input: CreateNoticeInput): CreateNotice | null {
  if (input.isPending) return input.isConnected ? null : { kind: "waitsForHost" };
  if (!input.provider || !input.entries?.length) return null;
  const entry = input.entries.find((candidate) => candidate.provider === input.provider);
  if (!entry || entry.status === "unavailable") {
    return { kind: "providerGone", provider: entry?.label ?? input.provider };
  }
  const used = resolveEffectiveModel(input.models, input.usedModelId);
  const isLastOffered = resolveEffectiveModel(input.models, input.lastModelId ?? "") !== null;
  // "default" is what drafts held before providers named their models; it names none that can go.
  if (!used || !input.lastModelId || input.lastModelId === "default" || isLastOffered) return null;
  return { kind: "modelGone", model: input.lastModelId, used: used.label };
}

/**
 * Whether Create has to wait: he can press it before this device knows which provider he uses,
 * which it reads from the host as the app starts.
 */
export function isProviderStillResolving(input: {
  provider: string | null;
  isModelLoading: boolean;
  isConnected: boolean;
}): boolean {
  return input.provider === null && (input.isModelLoading || !input.isConnected);
}
