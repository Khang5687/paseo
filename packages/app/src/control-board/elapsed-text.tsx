import { useCallback, useRef, type ReactElement } from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";
import { formatElapsed } from "./model";
import { useNowText } from "./use-now";

/** The time since `since`, counting. A tick renders this text and nothing around it. */
export function ElapsedText({
  since,
  style,
}: {
  since: number;
  style?: StyleProp<TextStyle>;
}): ReactElement {
  const ref = useRef<Text>(null);
  const format = useCallback((now: number) => formatElapsed(now - since), [since]);
  const text = useNowText(format, ref);
  return (
    <Text ref={ref} style={style}>
      {text}
    </Text>
  );
}
