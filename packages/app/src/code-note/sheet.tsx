import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, SheetHeaderSubtitle } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { ScrollView } from "@/components/ui/scroll-view";
import type { CodeNoteFlow } from "./use-code-note";
import type { CodeNoteLine, CodeNoteTarget } from "./model";

/** Lines the note box shows of what was circled; the message gets all of them. */
const PREVIEW_LINES = 6;
const SNAP_POINTS = ["60%", "90%"];
/** Fits the whole preview and the note; the card shrinks below it when the keyboard is up. */
const WIDE_HEIGHT = 440;
const PREVIEW_PREFIX: Record<CodeNoteLine["kind"], string> = {
  add: "+",
  remove: "-",
  context: " ",
};

/** The note box that opens when lines are circled. */
export function CodeNoteSheet({ flow }: { flow: CodeNoteFlow }) {
  if (!flow.target) return null;
  return <OpenCodeNoteSheet target={flow.target} onClose={flow.close} onAdd={flow.add} />;
}

function OpenCodeNoteSheet({
  target,
  onClose,
  onAdd,
}: {
  target: CodeNoteTarget;
  onClose: () => void;
  onAdd: (note: string) => void;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const header = useMemo(
    () => ({
      title: t("review.codeNote.title"),
      subtitle: <SheetHeaderSubtitle text={target.path} testID="code-note-path" />,
    }),
    [t, target.path],
  );
  const add = useCallback(() => onAdd(note), [note, onAdd]);
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
        <Button variant="secondary" onPress={onClose}>
          {t("review.codeNote.cancel")}
        </Button>
        <Button
          variant="default"
          accessibilityLabel={t("review.codeNote.addAccessibility")}
          onPress={add}
          testID="code-note-add"
        >
          {t("review.codeNote.add")}
        </Button>
      </View>
    ),
    [add, onClose, t],
  );
  const shown = target.lines.slice(0, PREVIEW_LINES);
  const hidden = target.lines.length > shown.length;
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={onClose}
      snapPoints={SNAP_POINTS}
      desktopHeight={WIDE_HEIGHT}
      scrollable={false}
      testID="code-note-sheet"
      footer={footer}
      contentStyle={styles.body}
    >
      <ScrollView
        style={styles.preview}
        contentContainerStyle={styles.previewLines}
        keyboardShouldPersistTaps="handled"
        testID="code-note-lines"
      >
        {shown.map((line) => (
          <PreviewLine
            key={`${line.kind}:${line.number}`}
            line={line}
            diff={target.source === "diff"}
          />
        ))}
        {hidden ? <Text style={styles.more}>…</Text> : null}
      </ScrollView>
      <FormTextInput
        multiline
        accessibilityLabel={t("review.codeNote.title")}
        placeholder={t("review.codeNote.placeholder")}
        initialValue=""
        onChangeText={setNote}
        frameStyle={styles.input}
        testID="code-note-input"
      />
    </AdaptiveModalSheet>
  );
}

function PreviewLine({ line, diff }: { line: CodeNoteLine; diff: boolean }) {
  const prefix = diff ? PREVIEW_PREFIX[line.kind] : "";
  return (
    <View style={styles.line}>
      <Text style={styles.number}>{line.number ?? ""}</Text>
      <Text style={styles.code} numberOfLines={1}>
        {prefix}
        {line.text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { paddingVertical: theme.spacing[3], gap: theme.spacing[3] },
  // The preview gives up its room first, so the note keeps its lines above the keyboard.
  preview: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface1,
  },
  previewLines: { padding: theme.spacing[2] },
  line: { flexDirection: "row", gap: theme.spacing[2] },
  number: {
    minWidth: 32,
    textAlign: "right",
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  code: {
    flex: 1,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  more: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  input: { flexGrow: 1, flexShrink: 0 },
  actions: { flex: 1, flexDirection: "row", justifyContent: "flex-end", gap: theme.spacing[2] },
}));
