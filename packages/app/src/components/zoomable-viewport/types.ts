import type { ComponentType, ReactElement, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import type { ViewportFitOptions, ViewportPanes, ViewportSize } from "./geometry";

export interface ZoomableViewportAction {
  icon: ComponentType<{ size?: number; color?: string }>;
  label: string;
  onPress: () => void;
  testID?: string;
}

/** Wraps content in the viewport's zoom. The result fills its parent and centers the content. */
export type ZoomedContent = (content: ReactNode) => ReactElement;

export interface ZoomableViewportProps {
  contentSize: ViewportSize;
  /**
   * What zooms. A function lays out several contents that zoom and move as one: each `zoomed(…)`
   * goes in a parent as large as the canvas, or as one of its `panes`.
   */
  children: ReactNode | ((zoomed: ZoomedContent) => ReactNode);
  /** Splits the canvas in two equal panes that show the same spot. `children` places them. */
  panes?: ViewportPanes;
  actions?: ZoomableViewportAction[];
  /**
   * The buttons over the canvas. `auto` shows them on web while the pointer is on the canvas, and
   * always elsewhere. With `none` pinch, wheel and double tap still zoom.
   */
  controls?: "auto" | "always" | "none";
  accessibilityLabel?: string;
  fit?: ViewportFitOptions;
  maxScale?: number;
  minScale?: number;
  onPressOutsideContent?: () => void;
  /**
   * A tap anywhere on the canvas, at once. It takes the place of the double tap, which would hold
   * every tap back to see whether a second one follows.
   */
  onPress?: () => void;
  /** How far a double tap zooms in from the whole content. Without it a double tap only resets. */
  doubleTapScale?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  wheelActivation?: "always" | "modifier";
  /**
   * Web only. Gives the canvas this height and puts the buttons in a row of their own above it.
   * Without it the canvas fills `style` and the buttons lie over its corner.
   */
  canvasHeight?: number;
}
