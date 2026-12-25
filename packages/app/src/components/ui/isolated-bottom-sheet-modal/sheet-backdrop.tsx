import { BottomSheetBackdrop, type BottomSheetBackdropProps } from "@gorhom/bottom-sheet";
import { Pressable, StyleSheet } from "react-native";

/**
 * What a backdrop tap does. `dismiss` takes the top modal off the stack and unmounts it; `close`
 * only slides this sheet down, so a sheet that keeps its content through a close can veto it.
 */
export type SheetBackdropPress = "dismiss" | "close" | "none";

export interface SheetBackdropProps extends BottomSheetBackdropProps {
  opacity?: number;
  pressBehavior: SheetBackdropPress;
  /** Hears a press the backdrop itself does nothing with (`pressBehavior: "none"`). */
  onInertPress?: () => void;
}

export function SheetBackdrop({ pressBehavior, onInertPress, ...props }: SheetBackdropProps) {
  // Gorhom's native backdrop closes its own sheet, which here is always the top one. An inert one
  // attaches no tap gesture at all, so what hears the press sits inside it.
  return (
    <BottomSheetBackdrop
      {...props}
      appearsOnIndex={0}
      disappearsOnIndex={-1}
      pressBehavior={pressBehavior === "none" ? "none" : "close"}
    >
      {pressBehavior === "none" && onInertPress ? (
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onInertPress} />
      ) : null}
    </BottomSheetBackdrop>
  );
}
