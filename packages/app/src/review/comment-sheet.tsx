import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { FormTextInput } from "@/components/ui/form-field";
import { Button } from "@/components/ui/button";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import type { InlineReviewActions, InlineReviewEditorState } from "./geometry";

export function ReviewCommentSheet({
  editor,
  reviewActions,
  onChangeBody,
  onDismiss,
  enabled,
}: {
  enabled: boolean | undefined;
  editor: InlineReviewEditorState | null;
  reviewActions: InlineReviewActions;
  onChangeBody: (body: string) => void;
  /** Closes the sheet and keeps the typed words for this line. Only Cancel drops them. */
  onDismiss: () => void;
}) {
  if (enabled === false || !editor) return null;
  return (
    <OpenReviewCommentSheet
      editor={editor}
      reviewActions={reviewActions}
      onChangeBody={onChangeBody}
      onDismiss={onDismiss}
    />
  );
}

function OpenReviewCommentSheet({
  editor,
  reviewActions,
  onChangeBody,
  onDismiss,
}: {
  editor: InlineReviewEditorState;
  reviewActions: InlineReviewActions;
  onChangeBody: (body: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const isShort = useViewportSnapshot().height < SHORT_WINDOW_HEIGHT;
  const context = `${editor.target.filePath} · ${editor.target.side === "old" ? "−" : "+"}${editor.target.lineNumber}`;
  const header = useMemo(
    () => ({
      title: t("review.comment.label"),
      subtitle: <Text style={styles.context}>{context}</Text>,
    }),
    [context, t],
  );
  const { onSaveEditor, onCancelEditor } = reviewActions;
  const handleSave = useCallback(() => onSaveEditor(editor.body), [onSaveEditor, editor.body]);
  const canSave = editor.body.trim().length > 0;
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
        <Button
          variant="secondary"
          accessibilityLabel={t("review.comment.cancelAccessibility")}
          onPress={onCancelEditor}
        >
          {t("review.comment.cancel")}
        </Button>
        <Button
          variant="default"
          accessibilityLabel={t("review.comment.saveAccessibility")}
          disabled={!canSave}
          onPress={handleSave}
        >
          {t("common.actions.save")}
        </Button>
      </View>
    ),
    [canSave, handleSave, onCancelEditor, t],
  );
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={onDismiss}
      snapPoints={isShort ? SHORT_WINDOW_SNAP_POINTS : COMMENT_SNAP_POINTS}
      desktopHeight={isShort ? "85%" : "50%"}
      scrollable={false}
      testID="review-comment-sheet"
      footer={footer}
    >
      <FormTextInput
        key={editor.target.key + (editor.commentId ?? "new")}
        multiline
        accessibilityLabel={t("review.comment.label")}
        placeholder={t("review.comment.placeholder")}
        initialValue={editor.body}
        onChangeText={onChangeBody}
        frameStyle={styles.input}
        testID="review-comment-input"
      />
    </AdaptiveModalSheet>
  );
}

const COMMENT_SNAP_POINTS = ["50%", "90%"];
/** Below this, half the window is all title and buttons, and leaves no room to see the words. */
const SHORT_WINDOW_HEIGHT = 640;
const SHORT_WINDOW_SNAP_POINTS = ["90%"];

const styles = StyleSheet.create((theme) => ({
  context: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  input: { flex: 1, minHeight: 0 },
  actions: { flex: 1, flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
}));
