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
 * Whether Create can make the chat now. Without the host it `waits`. It also does while the form has
 * no provider yet: the form takes the one he used last once the host has said what it offers. A
 * device that remembers none `needsModel`, however long it waits, so Create says so at once.
 */
export function resolveCreateReadiness(input: {
  provider: string | null;
  /** What this device remembers, or was opened with. Undefined while it still reads that. */
  rememberedProvider: string | null | undefined;
  isModelLoading: boolean;
  isConnected: boolean;
}): "ready" | "waits" | "needsModel" {
  if (input.provider === null && input.rememberedProvider === null) return "needsModel";
  if (!input.isConnected) return "waits";
  if (input.provider !== null) return "ready";
  return input.isModelLoading || input.rememberedProvider === undefined ? "waits" : "needsModel";
}
