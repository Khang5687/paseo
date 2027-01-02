import { z } from "zod";
import { createKeptDictationBackend } from "./backend";
import type { KeptDictationBackend } from "./backend.types";

/** Kept dictations across all chats. Keeping one more deletes the oldest. */
export const MAX_KEPT_DICTATIONS = 5;

const KeptDictationSchema = z.object({
  /** One per composer, see `keptDictationKey`. */
  key: z.string(),
  /** The chat the dictation was for. Null in a draft composer, which has no agent yet. */
  agentId: z.string().nullable(),
  format: z.string(),
  /** Why speech-to-text failed, shown in the composer until Retry or X. */
  error: z.string(),
  savedAt: z.number(),
  /** Base64 audio, in the order it was recorded. */
  segments: z.array(z.string()).min(1).readonly(),
});

/** A failed dictation's audio, kept on the device until it is sent or discarded. */
export type KeptDictation = z.infer<typeof KeptDictationSchema>;

let backend: KeptDictationBackend | null = null;
let tail: Promise<unknown> = Promise.resolve();

/** Runs one storage operation at a time, so a slow save cannot land after the delete that followed it. */
function runInOrder<T>(operation: (store: KeptDictationBackend) => Promise<T>): Promise<T> {
  const run = tail.then(() => {
    backend ??= createKeptDictationBackend();
    return operation(backend);
  });
  tail = run.catch(() => undefined);
  return run;
}

/** The host plus the chat's agent id, or the draft composer's key when there is no agent yet. */
export function keptDictationKey(serverId: string, composerKey: string): string {
  return `${serverId}:${composerKey}`;
}

/** Replaces the dictation kept under the same key, then drops the oldest past the cap. */
export function keepDictation(dictation: Omit<KeptDictation, "savedAt">): Promise<void> {
  return runInOrder(async (store) => {
    await store.write({ ...dictation, savedAt: Date.now() });
    const keys = await store.listKeysOldestFirst();
    const excess = keys.slice(0, Math.max(0, keys.length - MAX_KEPT_DICTATIONS));
    for (const key of excess) {
      await store.remove(key);
    }
  });
}

export function loadKeptDictation(key: string): Promise<KeptDictation | null> {
  return runInOrder(async (store) => {
    const stored = await store.read(key);
    return stored === null ? null : KeptDictationSchema.parse(stored);
  });
}

/** The keys of every dictation on the device. */
export function listKeptDictationKeys(): Promise<string[]> {
  return runInOrder((store) => store.listKeysOldestFirst());
}

export function deleteKeptDictation(key: string): Promise<void> {
  return runInOrder((store) => store.remove(key));
}

/** Test-only hook to inject a deterministic backend. */
export function __setKeptDictationBackendForTests(next: KeptDictationBackend | null): void {
  backend = next;
  tail = Promise.resolve();
}
