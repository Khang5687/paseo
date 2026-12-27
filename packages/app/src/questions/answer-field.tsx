import { useCallback, useEffect, type ReactElement } from "react";
import { StyleSheet } from "react-native-unistyles";
import { createControlGeometry } from "@/components/ui/control-geometry";
import { FormTextInput } from "@/components/ui/form-field";
import { setCardFocus } from "./answer-store";

/** Lines the box shows before it scrolls. */
const MAX_LINES = 5;

/**
 * Where he answers in his own words. It grows with what he writes, so he can read all of it back,
 * and Enter finishes the answer (Shift+Enter breaks the line).
 */
export function AnswerField({
  cardKey,
  text,
  resetKey,
  placeholder,
  about,
  onChangeText,
  onSubmit,
  testID,
}: {
  /** `answerKey` of the card, so its chat stays put while the cursor is here. */
  cardKey: string;
  text: string;
  /** A new value puts `text` in the field; the field owns its words otherwise. */
  resetKey: string;
  placeholder: string;
  /** The question, for a screen reader: the placeholder is the same in every card. */
  about: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  testID: string;
}): ReactElement {
  const handleFocus = useCallback(() => setCardFocus(cardKey, true), [cardKey]);
  const handleBlur = useCallback(() => setCardFocus(cardKey, false), [cardKey]);
  // A field that goes away while it has the cursor sends no blur.
  useEffect(() => handleBlur, [handleBlur]);
  return (
    <FormTextInput
      size="sm"
      multiline
      initialValue={text}
      resetKey={resetKey}
      onChangeText={onChangeText}
      onSubmitEditing={onSubmit}
      onFocus={handleFocus}
      onBlur={handleBlur}
      // react-native-web reads only the first, native the second.
      blurOnSubmit
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      placeholder={placeholder}
      accessibilityLabel={`${placeholder}: ${about}`}
      frameStyle={styles.frame}
      inputStyle={styles.input}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  // One line high until there is more: the shared multiline box starts at several.
  frame: {
    minHeight: 0,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
  },
  input: {
    maxHeight: createControlGeometry(theme).fieldTextSm.lineHeight * MAX_LINES,
    _web: { fieldSizing: "content" },
  },
}));
