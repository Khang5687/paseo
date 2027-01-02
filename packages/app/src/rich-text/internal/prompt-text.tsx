import { useMemo, type ReactElement, type ReactNode } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AppearanceText } from "@/appearance/text";
import { MESSAGE_TEXT_DATASET } from "@/constants/message-text";
import type { PromptTextProps } from "../prompt/types";
import { renderSent, type Paint } from "./presentation";

// The view iOS, Android and GPUI get of a sent prompt. Both of its forms print the prompt exactly as
// written, so selecting and copying give back what was sent.

/**
 * Whether files, commands and skills are styled in their role's colors. Off until the native
 * composer draws them too: a prompt would otherwise change its look on send.
 */
const SHOWS_SOURCE_RUNS = false;

export function PromptText(props: PromptTextProps): ReactElement {
  return <PromptTextView {...props} showsSourceRuns={SHOWS_SOURCE_RUNS} />;
}

const paintPill: Paint<ReactNode>["pill"] = (pill, start) => (
  <Text key={start} style={[runStyles[pill.ink], runStyles[pill.fill]]}>
    {pill.source}
  </Text>
);

const paintAsWritten: Paint<ReactNode>["text"] = (source) => source;

/** `PromptText` with the choice of source runs made by the caller. */
export function PromptTextView({
  source,
  prompt,
  style,
  testID,
  paintText = paintAsWritten,
  showsSourceRuns,
}: PromptTextProps & { showsSourceRuns: boolean }): ReactElement {
  const content = useMemo(
    () =>
      showsSourceRuns
        ? renderSent(prompt, source, { text: paintText, pill: paintPill })
        : paintText(source, 0),
    [showsSourceRuns, prompt, source, paintText],
  );
  return (
    <AppearanceText selectable style={style} testID={testID} dataSet={MESSAGE_TEXT_DATASET}>
      {content}
    </AppearanceText>
  );
}

// One style per theme color a role can name.
const runStyles = StyleSheet.create((theme) => ({
  foreground: { color: theme.colors.foreground },
  promptAccent: { color: theme.colors.promptAccent },
  interactionHighlight: { backgroundColor: theme.colors.interactionHighlight },
  promptAccentFill: { backgroundColor: theme.colors.promptAccentFill },
}));
