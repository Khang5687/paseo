import { joinInlineRefTexts } from "@/composer/attachments/inline-refs";
import type { DraftInput } from "@/stores/draft-store/state";

function isEmpty(draft: DraftInput): boolean {
  return draft.attachments.length === 0 && draft.text.trim().length === 0;
}

/**
 * Two drafts as one: the words of `first`, an empty line, the words of `second`, and every image
 * and file of both. Words that come back to a message box that holds others already (a failed send,
 * an edited queued message, a draft moved to another project) join it this way, so neither is lost.
 */
export function joinDrafts(first: DraftInput, second: DraftInput): DraftInput {
  if (isEmpty(second)) return first;
  if (isEmpty(first)) return second;
  return {
    text: joinInlineRefTexts(first, second),
    attachments: [...first.attachments, ...second.attachments],
  };
}
