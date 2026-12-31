import { useCallback, useContext, type Ref } from "react";
import type { View } from "react-native";
import type { TextPressEvent } from "react-native-enriched-markdown";
import { TapReplyTextContext } from "./question-tap";

export interface QuestionTap {
  /** For the view around the reply. */
  ref: Ref<View> | undefined;
  /** For the reply's Markdown (`MarkdownTextPressContext`). */
  onTextPress: ((event: TextPressEvent) => void) | undefined;
}

/** Hears a tap on a question in a reply. The native text says itself which line he tapped. */
export function useQuestionTap(reply: string): QuestionTap {
  const tap = useContext(TapReplyTextContext);
  const onTextPress = useCallback(({ text }: TextPressEvent) => tap?.(text), [tap]);
  return { ref: undefined, onTextPress: tap && reply.includes("❓") ? onTextPress : undefined };
}
