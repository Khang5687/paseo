import type { RefObject } from "react";
import type { View } from "react-native";
import type { EdgeResize } from "./use-edge-resize";

/** Native drags the panel with `resize.gesture`. The web version reads touches itself. */
export function usePanelGrab(_panelRef: RefObject<View | null>, _resize: EdgeResize): void {}
