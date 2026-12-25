import type { AgentTimelinePromptIndexPayload } from "@getpaseo/client/internal/daemon-client";
import { hasPromptGap } from "./messages";
import type { ChatOutlinePrompt } from "./model";

/** The history an index belongs to. A rewind keeps the epoch and takes prompts away. */
export interface PromptHistory {
  epoch: string;
  rewindSeq: number | null;
}

export interface PromptIndexState {
  status: "idle" | "loading" | "ready" | "failed";
  prompts: readonly ChatOutlinePrompt[];
}

const NOTHING: PromptIndexState = { status: "idle", prompts: [] };

function isSameHistory(left: PromptHistory | null, right: PromptHistory | null): boolean {
  return left?.epoch === right?.epoch && left?.rewindSeq === right?.rewindSeq;
}

/**
 * Every prompt of one chat, from its host. The host reads the whole chat for it, which took seconds
 * on a busy one, so it is asked only when a list is about to show and the answer is kept.
 */
export class PromptIndex {
  private state = NOTHING;
  private history: PromptHistory | null = null;
  private request = 0;
  private listeners = new Set<() => void>();

  constructor(private readonly fetch: () => Promise<AgentTimelinePromptIndexPayload>) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = (): PromptIndexState => this.state;

  /** Forgets the prompts of another history. Call it whenever the chat's history changes. */
  follow(history: PromptHistory | null): void {
    if (isSameHistory(this.history, history)) return;
    this.history = history;
    this.request += 1;
    this.set(NOTHING);
  }

  /** A list is about to show, beside these loaded prompts, which have no hole between them. */
  need(loaded: readonly ChatOutlinePrompt[]): void {
    const { history, state } = this;
    if (!history || state.status === "loading") return;
    if (state.status === "ready" && !hasPromptGap(state.prompts, loaded)) return;
    const request = ++this.request;
    // What is known stays on screen while the rest comes.
    this.set({ ...state, status: "loading" });
    this.fetch().then(
      (payload) => {
        if (request !== this.request) return undefined;
        // The host numbered the history anew; the chat's own timeline brings the new epoch.
        if (payload.epoch !== history.epoch) this.set(NOTHING);
        else this.set({ status: "ready", prompts: payload.prompts });
        return undefined;
      },
      () => {
        if (request === this.request) this.set({ ...this.state, status: "failed" });
        return undefined;
      },
    );
  }

  private set(state: PromptIndexState): void {
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

const MAX_KEPT = 20;
const kept = new Map<string, PromptIndex>();

/** The chat's index, the same one when the chat is opened again. */
export function keepPromptIndex(key: string, create: () => PromptIndex): PromptIndex {
  const index = kept.get(key) ?? create();
  kept.delete(key);
  kept.set(key, index);
  for (const oldest of kept.keys()) {
    if (kept.size <= MAX_KEPT) break;
    kept.delete(oldest);
  }
  return index;
}
