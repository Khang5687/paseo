import type { ReviewableDiffTarget } from "@/utils/diff-layout";
import type { InlineReviewEditorState } from "../geometry";
import type { ReviewDraftComment } from "../state";

export interface ReviewCommentWriter {
  saveComment: (input: {
    key: string;
    id: string | null;
    comment: Pick<ReviewDraftComment, "filePath" | "side" | "lineNumber" | "body">;
  }) => void;
  deleteComment: (input: { key: string; id: string }) => void;
}

/** One editor belongs to one review draft; replacing the draft creates a fresh editor. */
export function createReviewEditor(key: string, writer: ReviewCommentWriter) {
  return buildReviewEditor(key, writer, () => {});
}

function buildReviewEditor(key: string, writer: ReviewCommentWriter, onUnused: () => void) {
  let editor: InlineReviewEditorState | null = null;
  /** Words typed for a line and neither saved nor cancelled, so leaving the line loses nothing. */
  const unsent = new Map<string, string>();
  const listeners = new Set<() => void>();
  function releaseIfUnused() {
    if (!editor && unsent.size === 0 && listeners.size === 0) onUnused();
  }
  function publish(next: InlineReviewEditorState | null) {
    editor = next;
    listeners.forEach((listener) => listener());
    releaseIfUnused();
  }
  function open(next: InlineReviewEditorState) {
    publish({ ...next, body: unsent.get(unsentKey(next)) ?? next.body });
  }
  function finish() {
    if (editor) unsent.delete(unsentKey(editor));
    publish(null);
  }
  return {
    getState: () => editor,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        queueMicrotask(releaseIfUnused);
      };
    },
    start: (target: ReviewableDiffTarget) => open({ target, commentId: null, body: "" }),
    edit: (target: ReviewableDiffTarget, comment: ReviewDraftComment) =>
      open({ target, commentId: comment.id, body: comment.body }),
    setBody: (body: string) => {
      if (!editor) return;
      if (body.trim()) unsent.set(unsentKey(editor), body);
      else unsent.delete(unsentKey(editor));
      publish({ ...editor, body });
    },
    /** Closes the editor and keeps its words for when the line is opened again. */
    dismiss: () => publish(null),
    cancel: finish,
    save: (body: string) => {
      const trimmedBody = body.trim();
      if (!editor || !trimmedBody) return;
      writer.saveComment({
        key,
        id: editor.commentId,
        comment: {
          filePath: editor.target.filePath,
          side: editor.target.side,
          lineNumber: editor.target.lineNumber,
          body: trimmedBody,
        },
      });
      finish();
    },
    delete: (id: string) => {
      writer.deleteComment({ key, id });
      if (editor?.commentId === id) finish();
    },
  };
}

function unsentKey(editor: InlineReviewEditorState): string {
  return JSON.stringify([editor.target.key, editor.commentId]);
}

/** An open draft survives presentation remounts; each presentation owns its editor for that draft. */
export function createReviewEditorScope(writer: ReviewCommentWriter) {
  const editors = new Map<string, ReturnType<typeof createReviewEditor>>();
  return {
    forDraft(key: string, presentation: string) {
      const owner = JSON.stringify([key, presentation]);
      let model = editors.get(owner);
      if (!model) {
        const created = buildReviewEditor(key, writer, () => {
          if (editors.get(owner) === created) editors.delete(owner);
        });
        model = created;
        editors.set(owner, model);
      }
      return model;
    },
  };
}
