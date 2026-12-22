import type { ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import type { SidebarSection } from "./types";

export interface NearRowsAreaProps {
  sections: readonly SidebarSection[];
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}

/** Native lists already build only the rows near the screen; see `near-rows-area.web.tsx`. */
export function NearRowsArea({ style, children }: NearRowsAreaProps) {
  return <View style={style}>{children}</View>;
}

export function useIsNearRow(_key: string): boolean {
  return true;
}
