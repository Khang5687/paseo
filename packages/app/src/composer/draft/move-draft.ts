import type { AgentAddress } from "@getpaseo/protocol/addresses";
import equal from "fast-deep-equal";
import type { UserComposerAttachment, WorkspaceComposerAttachment } from "@/attachments/types";
import { moveWorkspaceAttachments } from "@/attachments/workspace-attachments-store";
import { agentComposer } from "@/composer/agent-composer";
import { hasDraftContent } from "@/composer/draft/input-draft-core";
import { joinDrafts } from "@/composer/draft/join-drafts";
import { mapFileMentions, mentionsFile } from "@/rich-text";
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

/** Behind the last word: an offset is clamped to the text the box shows by then. */
const AT_THE_END = { start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER };

/** A chat that takes longer to come on screen gets the cursor later; the move does not wait on. */
const OPEN_WAIT_MS = 2_000;

/**
 * Opens a chat with the cursor in its box. The words are there even when the cursor is not.
 *
 * The box he comes from is emptied only after this. A phone swaps an emptied input for a new one
 * that takes the focus it had: that would take it from the box he goes to, and what he types next
 * would land in the wrong chat. Letting go of the focus instead closes the keyboard under him.
 */
async function openBox({ serverId, agentId }: AgentAddress): Promise<void> {
  const opened = agentComposer(serverId, agentId)
    .focus({ selection: AT_THE_END })
    .catch(() => undefined);
  await Promise.race([opened, new Promise((resolve) => setTimeout(resolve, OPEN_WAIT_MS))]);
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
  const { text, attachments } = readDraft(chat);
  return (
    mentionsFile(text) ||
    attachments.some(
      ({ kind }) =>
        kind === "file" ||
        kind === "workspace_file" ||
        kind === "agent_attachment" ||
        kind === "plugin_resource",
    )
  );
}

function fullPath(path: string, cwd: string): string {
  if (/^([/\\~]|[A-Za-z]:)/.test(path)) return path;
  return `${cwd.replace(/[\\/]+$/, "")}/${path}`;
}

/** Files named from the folder of `cwd`, for a chat that works in another one. */
function withFullPaths(draft: DraftInput, cwd: string): DraftInput {
  return {
    ...draft,
    text: mapFileMentions(draft.text, (path) => fullPath(path, cwd)),
    attachments: draft.attachments.map((attachment) =>
      attachment.kind === "workspace_file"
        ? { ...attachment, path: fullPath(attachment.path, cwd) }
        : attachment,
    ),
  };
}

/** The host's copy of a photo belongs to one chat's draft and goes with it, so another uploads its own. */
function withoutUploads(draft: DraftInput): DraftInput {
  return {
    ...draft,
    attachments: draft.attachments.map((attachment): UserComposerAttachment => {
      if (attachment.kind !== "image" || attachment.metadata.uploadId === undefined) {
        return attachment;
      }
      const { uploadId: _uploadId, ...metadata } = attachment.metadata;
      return { kind: "image", metadata };
    }),
  };
}

/** Quotes of a pull request, a page or a chat: every message box of a workspace shows them. */
export interface WorkspaceQuotes {
  attachments: readonly WorkspaceComposerAttachment[];
  fromScopeKey: string;
  toScopeKey: string;
}

/** Whether a box still holds this, and he wrote nothing in it since. */
function stillHolds(chat: AgentAddress, draft: DraftInput): boolean {
  return equal(withoutUploads(readDraft(chat)), withoutUploads(draft));
}

/**
 * Moves the unsent message of one chat to the end of another's message box: text, photos, files
 * and quotes, and opens that chat. Nothing is sent, and what the other box held stays above it.
 * Returns what puts it back and opens the first chat, or null when there was nothing to move.
 */
export async function moveDraft(input: {
  from: AgentAddress;
  to: AgentAddress;
  /** The folder of `from`, when `to` works in another one. */
  fromCwd: string | null;
  /** What `from` shows of its workspace, when `to` belongs to another one. */
  quotes: WorkspaceQuotes | null;
}): Promise<(() => Promise<void>) | null> {
  const { from, to, fromCwd, quotes } = input;
  // A saved draft in an older format is read in first, so neither box loses what it had.
  for (const chat of [from, to]) {
    await useDraftStore.getState().hydrateDraftInput({ draftKey: buildDraftStoreKey(chat) });
  }
  const moved = withoutUploads(readDraft(from));
  if (!hasDraftContent(moved) && !quotes) {
    await openBox(to);
    return null;
  }
  const held = readDraft(to);
  const joined = joinDrafts(held, fromCwd === null ? moved : withFullPaths(moved, fromCwd));
  const returnQuotes = quotes && moveWorkspaceAttachments(quotes);
  writeDraft(to, joined);
  await openBox(to);
  // He may have written on or sent it while the other chat opened. Then this box is his again.
  const isEmptied = stillHolds(from, moved);
  if (isEmptied) writeDraft(from, EMPTY);
  return async () => {
    returnQuotes?.();
    if (isEmptied) writeDraft(from, joinDrafts(moved, readDraft(from)));
    await openBox(from);
    // He may have edited or sent it there since. His newer words stay; this one gets a copy back.
    if (stillHolds(to, joined)) writeDraft(to, held);
  };
}
