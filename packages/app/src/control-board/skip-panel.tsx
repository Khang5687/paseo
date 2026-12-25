import { useCallback, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useSkipPanel, type TodoSkip } from "@/needs-you/skip-todo";
import { useAnswerField } from "./answer-typing";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import { boardText } from "./text-size";

/**
 * "Skip C4?" in the board's own colours. A dark ScopedTheme around the shared panel does not do: on
 * web it reaches only what renders with its parent, and the field and the buttons re-render alone on
 * focus and hover, so they would turn light in a light app theme.
 */
export function BoardSkipPanel({ skip, testID }: { skip: TodoSkip; testID: string }): ReactElement {
  return (
    <View style={styles.panel} testID={testID}>
      <Text style={styles.title}>{skip.title}</Text>
      <SkipReasons skip={skip} testID={testID} />
      <SkipField skip={skip} testID={testID} />
    </View>
  );
}

/** The agent's reasons, each sent with one tap. */
export function SkipReasons({
  skip,
  testID,
}: {
  skip: TodoSkip;
  testID: string;
}): ReactElement | null {
  if (skip.reasons.length === 0) return null;
  return (
    <View style={styles.reasons}>
      {skip.reasons.map((reason) => (
        <SkipReason key={reason} reason={reason} skip={skip} testID={`${testID}-reason`} />
      ))}
    </View>
  );
}

/** His own reason, and Skip. */
export function SkipField({ skip, testID }: { skip: TodoSkip; testID: string }): ReactElement {
  const { t } = useTranslation();
  const { autoFocus, onChangeText, onSkip } = useSkipPanel(skip);
  const busy = skip.disabled || skip.sending;
  const placeholder = t("needsYou.todos.skipReason");
  const { row, box, onFocus, onBlur } = useAnswerField(true);
  return (
    <View ref={row} style={styles.own} collapsable={false}>
      <FormTextInput
        ref={box}
        onFocus={onFocus}
        onBlur={onBlur}
        size="md"
        autoFocus={autoFocus}
        onChangeText={onChangeText}
        onSubmitEditing={onSkip}
        returnKeyType="done"
        placeholder={placeholder}
        placeholderTextColor={BOARD.muted}
        accessibilityLabel={placeholder}
        frameStyle={styles.field}
        inputStyle={styles.fieldText}
        testID={`${testID}-text`}
      />
      <Key
        label={t("needsYou.todos.skip")}
        small
        tone="lit"
        disabled={busy}
        onPress={onSkip}
        testID={`${testID}-send`}
      />
    </View>
  );
}

function SkipReason({
  reason,
  skip,
  testID,
}: {
  reason: string;
  skip: TodoSkip;
  testID: string;
}): ReactElement {
  const { send } = skip;
  const disabled = skip.disabled || skip.sending;
  const handlePress = useCallback(() => send(reason), [reason, send]);
  return (
    <PressHighlight
      style={styles.reason}
      highlightStyle={styles.reasonPressed}
      disabled={disabled}
      onPress={handlePress}
      accessibilityRole="button"
      aria-disabled={disabled}
      testID={testID}
    >
      <Text style={styles.reasonText}>{reason}</Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: {
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BOARD.cardBorder,
    backgroundColor: BOARD.card,
  },
  title: {
    color: BOARD.cardTitle,
    fontSize: boardText(theme, 15),
    fontWeight: "600",
  },
  reasons: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  reason: {
    justifyContent: "center",
    maxWidth: "100%",
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BOARD.chipRim,
    backgroundColor: BOARD.chip,
  },
  reasonPressed: {
    backgroundColor: BOARD.keyFace,
  },
  reasonText: {
    color: BOARD.text,
    fontSize: boardText(theme, 14),
  },
  own: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  field: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    borderColor: BOARD.fieldBorder,
    borderRadius: 10,
    backgroundColor: BOARD.field,
  },
  fieldText: {
    color: BOARD.text,
  },
}));
