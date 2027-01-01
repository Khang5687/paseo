import type { Ref } from "react";
import type { View, ViewProps } from "react-native";

export interface HeldOutput {
  /** The output, or the part of it that was there when he began to select. */
  shown: string;
  /** The command printed more than `shown`. */
  behind: boolean;
  /** Shows the newest output. Ends a selection. */
  release: () => void;
  /** For the view around the output's text. */
  boxProps: ViewProps & { ref?: Ref<View> };
}
