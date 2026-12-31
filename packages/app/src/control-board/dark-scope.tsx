import type { ReactElement, ReactNode } from "react";
import { ScopedTheme } from "react-native-unistyles";

/** Draws shared parts in the dark theme, so they read on the board in any app theme. */
export function DarkScope({ children }: { children: ReactNode }): ReactElement {
  return <ScopedTheme name="dark">{children}</ScopedTheme>;
}
