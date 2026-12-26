import type { RefObject } from "react";
import type { View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import type { MobilePanelView } from "@/stores/panel-store";
import type { MobilePanelMotionState } from "./model";

export interface ClosingOverlayInput {
  dockedShared: SharedValue<boolean>;
  motionState: SharedValue<MobilePanelMotionState>;
  panel: Exclude<MobilePanelView, "agent">;
}

/** Native views under one that takes no touches take none either, so there is nothing to mark. */
export function useClosingOverlayMark(_input: ClosingOverlayInput): RefObject<View | null> | null {
  return null;
}
