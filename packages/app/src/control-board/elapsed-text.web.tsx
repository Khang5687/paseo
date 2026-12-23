import { useCallback, useRef, type ReactElement } from "react";
import { Text } from "react-native";
import type { ElapsedTextProps } from "./elapsed-text-props";
import { formatElapsed } from "./model";
import { useNowText } from "./use-now";

/** The time since `since`, counting seconds. A tick renders this text and nothing around it. */
export function ElapsedText({ since, style }: ElapsedTextProps): ReactElement {
  const ref = useRef<Text>(null);
  const format = useCallback((now: number) => formatElapsed(now - since), [since]);
  const text = useNowText(format, ref);
  return (
    <Text ref={ref} style={style}>
      {text}
    </Text>
  );
}
