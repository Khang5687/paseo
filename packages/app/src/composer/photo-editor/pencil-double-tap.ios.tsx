import type { ReactElement } from "react";
import type { ViewStyle } from "react-native";
import { requireNativeViewManager, requireOptionalNativeModule } from "expo-modules-core";
import type { PencilDoubleTapProps } from "./pencil-double-tap";

interface NativeProps {
  onPencilDoubleTap: () => void;
  style: ViewStyle;
}

// An app binary built before the module existed has no view to mount.
const NativePencilDoubleTap =
  requireOptionalNativeModule("PaseoPencil") === null
    ? null
    : requireNativeViewManager<NativeProps>("PaseoPencil");

const HIDDEN: ViewStyle = { position: "absolute", width: 0, height: 0 };

/** Calls `onDoubleTap` when the Apple Pencil is double-tapped while this is mounted. */
export function PencilDoubleTap({ onDoubleTap }: PencilDoubleTapProps): ReactElement | null {
  if (!NativePencilDoubleTap) return null;
  return <NativePencilDoubleTap onPencilDoubleTap={onDoubleTap} style={HIDDEN} />;
}
