import type { ReactElement } from "react";
import type { StyleProp, TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { HostsAwayLine } from "@/components/hosts/hosts-away-line";
import { useChatListState } from "@/needs-you/use-needs-you";
import { BOARD } from "./board-colors";
import { idleWords } from "./catch-up";
import { boardText } from "./text-size";

// What the board says when it cannot know (docs/control-board.md, "A host that is away").

/** The hosts that are away, over the chats: theirs may be old or missing. */
export function BoardAwayLine({
  numberOfLines,
  style,
}: {
  numberOfLines: number;
  style?: StyleProp<TextStyle>;
}): ReactElement {
  const { away } = useChatListState();
  return (
    <HostsAwayLine
      hosts={away}
      missing="chats"
      numberOfLines={numberOfLines}
      style={[styles.line, style]}
      testID="board-away"
    />
  );
}

/** What the board says while it lists nothing; null while a host is away, as the line says that. */
export function useIdleWords(): string | null {
  const { t } = useTranslation();
  return idleWords(useChatListState(), t);
}

const styles = StyleSheet.create((theme) => ({
  line: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13),
    lineHeight: boardText(theme, 18),
  },
}));
