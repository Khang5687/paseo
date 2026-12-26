import type { AgentOwnerDraft } from "@getpaseo/protocol/hidden-chats/schemas";

/**
 * Which owner drafts this device already put into a chat's message box (docs/hidden-chats.md).
 * The daemon keeps a draft until the app takes it, and every agent update carries the list again
 * until then, so a draft is remembered here until the snapshot drops it: it goes into the box once.
 */
export class OwnerDraftIntake {
  private readonly takenByChat = new Map<string, Set<string>>();

  /**
   * The drafts of `drafts` this device has not put in the box yet, in their order, now marked as
   * taken. Forgets taken ids the snapshot no longer holds.
   */
  claim(chatKey: string, drafts: readonly AgentOwnerDraft[] | undefined): AgentOwnerDraft[] {
    const current = drafts ?? [];
    const previous = this.takenByChat.get(chatKey);
    const taken = new Set<string>();
    const fresh: AgentOwnerDraft[] = [];
    for (const draft of current) {
      if (previous?.has(draft.id)) {
        taken.add(draft.id);
      } else if (!taken.has(draft.id)) {
        taken.add(draft.id);
        fresh.push(draft);
      }
    }
    if (taken.size > 0) this.takenByChat.set(chatKey, taken);
    else this.takenByChat.delete(chatKey);
    return fresh;
  }

  /** A claim whose drafts never reached the box: the next snapshot offers them again. */
  release(chatKey: string, draftIds: readonly string[]): void {
    const taken = this.takenByChat.get(chatKey);
    if (!taken) return;
    for (const id of draftIds) taken.delete(id);
    if (taken.size === 0) this.takenByChat.delete(chatKey);
  }
}

/** The message box text with the drafts after it: oldest first, a blank line between each. */
export function appendOwnerDrafts(current: string, drafts: readonly AgentOwnerDraft[]): string {
  const block = drafts.map((draft) => draft.text).join("\n\n");
  if (!block) return current;
  const kept = current.trimEnd();
  return kept ? `${kept}\n\n${block}` : block;
}
