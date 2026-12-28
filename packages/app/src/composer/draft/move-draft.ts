import type { AgentAddress } from "@getpaseo/protocol/addresses";
import equal from "fast-deep-equal";
import type { UserComposerAttachment } from "@/attachments/types";
import { agentComposer } from "@/composer/agent-composer";
import { hasDraftContent } from "@/composer/draft/input-draft-core";
import { joinDrafts } from "@/composer/draft/join-drafts";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore, type DraftInput } from "@/stores/draft-store";

const EMPTY: DraftInput = { text: "", attachments: [] };

/** What the box holds right now: typing reaches the store a frame late. */
function readDraft(chat: AgentAddress): DraftInput {
  const draftKey = buildDraftStoreKey(chat);
  const store = useDraftStore.getState();
  store.flushDraftText(draftKey);
  return store.getDraftInput(draftKey) ?? EMPTY;
}

/** Works for a box on screen and for one that is not. */
function writeDraft(chat: AgentAddress, draft: DraftInput): void {
  const composer = agentComposer(chat.serverId, chat.agentId);
  // The text can name an attachment, so what it names is there first.
  composer.changeAttachments(() => draft.attachments);
  composer.setPrompt(draft.text);
}

/** Whether what the draft holds lives on its own host, so no other host can read it. */
export function holdsFilesOfItsHost(chat: AgentAddress): boolean {
  return readDraft(chat).attachments.some(
    ({ kind }) =>
      kind === "file" ||
      kind === "workspace_file" ||
      kind === "agent_attachment" ||
      kind === "plugin_resource",
  );
}

/** A file named from the folder of `cwd`, for a chat that works in another one. */
function withFullPath(attachment: UserComposerAttachment, cwd: string): UserComposerAttachment {
  if (attachment.kind !== "workspace_file" || /^([/~]|[A-Za-z]:)/.test(attachment.path)) {
    return attachment;
  }
  return { ...attachment, path: `${cwd.replace(/[\\/]+$/, "")}/${attachment.path}` };
}

/**
 * Moves the unsent message of one chat to the end of another's message box: text, photos, files
 * and quotes. Nothing is sent, and what the other box held stays above it. Returns what puts it
 * back, or null when there was nothing to move.
 */
export async function moveDraft(input: {
  from: AgentAddress;
  to: AgentAddress;
  /** The folder of `from`, when `to` works in another one. */
  fromCwd: string | null;
}): Promise<(() => void) | null> {
  const { from, to, fromCwd } = input;
  // A saved draft in an older format is read in first, so neither box loses what it had.
  for (const chat of [from, to]) {
    await useDraftStore.getState().hydrateDraftInput({ draftKey: buildDraftStoreKey(chat) });
  }
  const moved = readDraft(from);
  if (!hasDraftContent(moved)) return null;
  const held = readDraft(to);
  const attachments =
    fromCwd === null
      ? moved.attachments
      : moved.attachments.map((attachment) => withFullPath(attachment, fromCwd));
  const joined = joinDrafts(held, { text: moved.text, attachments });
  writeDraft(to, joined);
  writeDraft(from, EMPTY);
  return () => {
    // He may have edited or sent it there since. His newer words stay; this one gets a copy back.
    if (equal(readDraft(to), joined)) writeDraft(to, held);
    writeDraft(from, joinDrafts(moved, readDraft(from)));
  };
}
