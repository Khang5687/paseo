import equal from "fast-deep-equal";

/**
 * Something he edits in settings. His changes live here and not in the editor's own state, so an
 * editor that goes away without asking him (the host drops, the page reloads) loses nothing: the
 * next one opened under the same key carries on.
 */
export interface SettingsEdit<Value> {
  /** Holds changes he neither saved nor threw away. */
  isDirty: () => boolean;
  read: () => Value;
  change: (value: Value) => void;
  /**
   * What he has now is on its way to the host. Leaving with no more than that asks nothing: he said
   * save. `saveFailed` or `settle` ends it.
   */
  saveStarted: () => void;
  saveFailed: () => void;
  /** `saved` is stored now. `draft` is what he has if he kept typing while it was being stored. */
  settle: (saved: Value, draft?: Value) => void;
  /** Whether the editor may close: asks him first when there are changes, once at a time. */
  confirmDiscard: () => Promise<boolean>;
  subscribeDirty: (listener: () => void) => () => void;
}

interface KeptEdit {
  saved: unknown;
  draft: unknown;
}

export interface SettingsEdits {
  open: <Value>(key: string, saved: Value) => SettingsEdit<Value>;
  /** The changes kept under a key, or null when nothing there is unsaved. */
  peek: <Value>(key: string) => Value | null;
  /** The thing being edited is gone, and his changes with it. */
  drop: (key: string) => void;
}

export function createSettingsEdits(askToDiscard: () => Promise<boolean>): SettingsEdits {
  const kept = new Map<string, KeptEdit>();

  function open<Value>(key: string, saved: Value): SettingsEdit<Value> {
    let current: KeptEdit = kept.get(key) ?? { saved, draft: saved };
    let question: Promise<boolean> | null = null;
    let sent: { draft: unknown } | null = null;
    const listeners = new Set<() => void>();
    const isDirty = () => kept.has(key);

    function store(next: KeptEdit): void {
      const wasDirty = isDirty();
      current = next;
      if (equal(next.draft, next.saved)) kept.delete(key);
      else kept.set(key, next);
      if (wasDirty === isDirty()) return;
      for (const listener of listeners) listener();
    }

    return {
      isDirty,
      read: () => current.draft as Value,
      change: (draft) => store({ saved: current.saved, draft }),
      saveStarted: () => {
        sent = { draft: current.draft };
      },
      saveFailed: () => {
        sent = null;
      },
      settle: (stored, draft = stored) => {
        sent = null;
        store({ saved: stored, draft });
      },
      confirmDiscard: () => {
        if (!isDirty() || (sent && equal(sent.draft, current.draft))) return Promise.resolve(true);
        question ??= askToDiscard()
          .then((discard) => {
            // What is on its way to the host stays his; only the words after it go.
            if (discard) store({ saved: current.saved, draft: sent ? sent.draft : current.saved });
            return discard;
          })
          .finally(() => {
            question = null;
          });
        return question;
      },
      subscribeDirty: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  }

  return {
    open,
    peek: <Value>(key: string) => (kept.get(key)?.draft as Value | undefined) ?? null,
    drop: (key) => {
      kept.delete(key);
    },
  };
}
