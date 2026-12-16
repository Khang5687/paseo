import type { KeptDictation } from "./store";

/** Where kept dictations live on this platform. Writes are on disk when they resolve. */
export interface KeptDictationBackend {
  /** The stored value, not yet validated, or null when nothing is kept under `key`. */
  read(key: string): Promise<unknown>;
  write(dictation: KeptDictation): Promise<void>;
  /** Succeeds when nothing is kept under `key`. */
  remove(key: string): Promise<void>;
  listKeysOldestFirst(): Promise<string[]>;
}
