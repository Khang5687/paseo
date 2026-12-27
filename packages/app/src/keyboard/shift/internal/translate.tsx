import type { ReactNode } from "react";
import { View, type ViewProps } from "react-native";

interface KeyboardTranslateViewProps extends ViewProps {
  children: ReactNode;
  enabled?: boolean;
  bottomClearance?: number;
  /** Part of this view's own bottom that the open keyboard lies over instead of lifting it. */
  covered?: number;
  keyboardGap?: number;
}

export function KeyboardTranslateView({
  children,
  enabled: _enabled,
  bottomClearance: _bottomClearance,
  covered: _covered,
  keyboardGap: _keyboardGap,
  ...props
}: KeyboardTranslateViewProps) {
  return <View {...props}>{children}</View>;
}
