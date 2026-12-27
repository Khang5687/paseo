import type { ReactNode } from "react";
import { View } from "react-native";

const FILL = { flex: 1, minHeight: 0 } as const;

// Circling lines draws with Skia, which the GPUI build does not have: the code stays as it is.
export function CodeCircleLayer({ children }: { children: ReactNode }) {
  return <View style={FILL}>{children}</View>;
}
