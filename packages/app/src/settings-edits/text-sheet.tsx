import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { peekSettingsEdit, useSettingsEdit } from ".";

interface SettingsTextSheetProps {
  /** Names the text across the app: unsaved words come back when a sheet opens under it again. */
  editKey: string;
  title: string;
  hint?: string;
  placeholder: string;
  savedText: string;
  /** An empty text cannot be saved. */
  required?: boolean;
  /** The host is away: he can go on typing, and Save waits until it is back. */
  isOffline?: boolean;
  /** Rejects when the text was not stored; the sheet then says why and keeps the words. */
  onSave: (text: string) => Promise<void>;
  onClose: () => void;
  testID: string;
}

/**
 * The one sheet for a long text in settings. It closes when the words are saved, or when he says
 * they can go.
 */
export function SettingsTextSheet({
  editKey,
  title,
  hint,
  placeholder,
  savedText,
  required = false,
  isOffline = false,
  onSave,
  onClose,
  testID,
}: SettingsTextSheetProps) {
  const { t } = useTranslation();
  const {
    value: text,
    hasChanges,
    change,
    saveStarted,
    saveFailed,
    settle,
    confirmDiscard,
  } = useSettingsEdit(editKey, savedText);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const header = useMemo<SheetHeader>(
    () => ({
      title,
      ...(hint ? { subtitle: <Text style={styles.hint}>{hint}</Text> } : {}),
    }),
    [hint, title],
  );

  const handleChange = useCallback(
    (next: string) => {
      change(next);
      setError(null);
    },
    [change],
  );

  const handleClose = useCallback(() => {
    const close = async () => {
      if (await confirmDiscard()) onClose();
    };
    void close();
  }, [confirmDiscard, onClose]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    setError(null);
    saveStarted();
    try {
      await onSave(text);
      settle(text);
      onClose();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      saveFailed(`${title}: ${message}`);
      setError(message);
    } finally {
      setIsSaving(false);
    }
  }, [onClose, onSave, saveFailed, saveStarted, settle, text, title]);

  const canSave = hasChanges && !isOffline && !isSaving && !(required && text.trim().length === 0);

  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={handleClose}
      dismissible={!isSaving}
      preventAutoDismiss={hasChanges}
      testID={`${testID}-sheet`}
      desktopMaxWidth={560}
    >
      <FormTextInput
        multiline
        numberOfLines={4}
        textAlignVertical="top"
        autoFocus
        initialValue={text}
        onChangeText={handleChange}
        placeholder={placeholder}
        accessibilityLabel={title}
        editable={!isSaving}
        invalid={error !== null}
        testID={`${testID}-input`}
      />
      {isOffline ? (
        <Alert
          size="sm"
          variant="warning"
          title={t("workspace.terminal.hostDisconnected")}
          testID={`${testID}-offline`}
        />
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={settingsStyles.rowError} testID={`${testID}-error`}>
          {error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button variant="ghost" onPress={handleClose} disabled={isSaving}>
          {t("common.actions.cancel")}
        </Button>
        <Button
          variant="default"
          onPress={handleSave}
          disabled={!canSave}
          loading={isSaving}
          testID={`${testID}-save`}
        >
          {t("common.actions.save")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

/** Whether a text sheet is open. One whose words were cut off unsaved opens again by itself. */
export function useSettingsTextSheet(editKey: string) {
  const [isOpen, setIsOpen] = useState(() => peekSettingsEdit(editKey) !== null);
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  return { isOpen, open, close };
}

const styles = StyleSheet.create((theme) => ({
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
