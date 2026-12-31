import equal from "fast-deep-equal";

/**
 * Something he edits in settings. His changes live here and not in the editor's own state, so an
 * editor that goes away without asking him (the host drops, the page reloads) loses nothing: the
 * next one opened under the same key carries on.
 */
export interface SettingsEdit<Value> {
  /** Holds changes he neither saved nor threw away. */
  isDirty: () => boolean;
  /** Leaving now would lose words: there are changes, and more than what Save is already sending. */
  wouldLoseWords: () => boolean;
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
  /** He threw his changes away. What is on its way to the host stays. */
  discard: () => void;
  /** Whether the editor may close: asks him first when there are changes, once at a time. */
  confirmDiscard: () => Promise<boolean>;
  /** Hears when `isDirty` or `wouldLoseWords` changes. */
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
    const wouldLoseWords = () => isDirty() && !(sent && equal(sent.draft, current.draft));

    function update(apply: () => void): void {
      const wasDirty = isDirty();
      const wouldHaveLost = wouldLoseWords();
      apply();
      if (wasDirty === isDirty() && wouldHaveLost === wouldLoseWords()) return;
      for (const listener of listeners) listener();
    }

    function store(next: KeptEdit): void {
      current = next;
      if (equal(next.draft, next.saved)) kept.delete(key);
      else kept.set(key, next);
    }

    // What is on its way to the host stays his; only the words after it go.
    const discard = () =>
      update(() => store({ saved: current.saved, draft: sent ? sent.draft : current.saved }));

    return {
      isDirty,
      wouldLoseWords,
      discard,
      read: () => current.draft as Value,
      change: (draft) => update(() => store({ saved: current.saved, draft })),
      saveStarted: () =>
        update(() => {
          sent = { draft: current.draft };
        }),
      saveFailed: () =>
        update(() => {
          sent = null;
        }),
      settle: (stored, draft = stored) =>
        update(() => {
          sent = null;
          store({ saved: stored, draft });
        }),
      confirmDiscard: () => {
        if (!wouldLoseWords()) return Promise.resolve(true);
        question ??= askToDiscard()
          .then((discarded) => {
            if (discarded) discard();
            return discarded;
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
