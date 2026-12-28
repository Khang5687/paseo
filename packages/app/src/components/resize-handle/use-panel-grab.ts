import type { RefObject } from "react";
import type { View } from "react-native";
import type { EdgeResize } from "./use-edge-resize";

/** What a drag on the panel itself needs from the platform. Native gestures need nothing. */
export function usePanelGrab(_panelRef: RefObject<View | null>, _resize: EdgeResize): void {}
