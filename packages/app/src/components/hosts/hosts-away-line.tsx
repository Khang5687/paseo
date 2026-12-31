import type { ReactElement } from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";

const WORDS = {
  chats: "needsYou.hostsAway",
  notes: "notes.screen.hostsAway",
  schedules: "schedules.hostsAway",
} as const;

/** The gray line of a page that reads every host: which are away, so what it lists may be short. */
export function HostsAwayLine({
  hosts,
  missing,
  style,
  numberOfLines,
  testID,
}: {
  /** Their names; no line without one. */
  hosts: readonly string[];
  /** What the page lists. */
  missing: keyof typeof WORDS;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  testID: string;
}): ReactElement | null {
  const { t } = useTranslation();
  if (hosts.length === 0) return null;
  return (
    <Text style={[styles.line, style]} numberOfLines={numberOfLines} role="status" testID={testID}>
      {t(WORDS[missing], { hosts: hosts.join(", ") })}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
