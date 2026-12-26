import type { KeptDictationBackend } from "./backend.types";
import type { KeptDictation } from "./store";

/** An in-memory backend for tests; a rewrite moves its key to the newest end, as on disk. */
export class MemoryKeptDictationBackend implements KeptDictationBackend {
  readonly records = new Map<string, KeptDictation>();
  writes = 0;

  async read(key: string): Promise<unknown> {
    return this.records.get(key) ?? null;
  }

  async write(dictation: KeptDictation): Promise<void> {
    this.writes += 1;
    this.records.delete(dictation.key);
    this.records.set(dictation.key, dictation);
  }

  async remove(key: string): Promise<void> {
    this.records.delete(key);
  }

  async listKeysOldestFirst(): Promise<string[]> {
    return [...this.records.keys()];
  }
}
