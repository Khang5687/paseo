import { useEffect, useMemo, useRef } from "react";
import { Animated, type StyleProp, type ViewStyle } from "react-native";
import { useIndicatorMotion } from "@/components/indicator-motion";

/** Opaque handle shared by a skeleton's shapes so they animate in lockstep. */
class SkeletonPulseHandle {
  readonly #value: Animated.Value;

  constructor(value: Animated.Value) {
    this.#value = value;
  }

  static valueOf(handle: SkeletonPulseHandle): Animated.Value {
    return handle.#value;
  }
}

export type { SkeletonPulseHandle };

/** One looping value per skeleton, shared by its shapes so they pulse together. */
export function useSkeletonPulse(): SkeletonPulseHandle {
  const handleRef = useRef<SkeletonPulseHandle | null>(null);
  if (!handleRef.current) {
    handleRef.current = new SkeletonPulseHandle(new Animated.Value(0));
  }
  const handle = handleRef.current;
  // A closed drawer keeps its skeleton mounted, and a loop nobody sees still draws every frame.
  const isMoving = useIndicatorMotion() === "moving";

  useEffect(() => {
    const value = SkeletonPulseHandle.valueOf(handle);
    if (!isMoving) {
      // Where the loop starts, so it does not jump when the panel is shown again. Not in the cleanup:
      // on an unmount that would make a native node again that nothing drops.
      value.setValue(0);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(value, { toValue: 1, duration: 1000, useNativeDriver: true }),
        Animated.timing(value, { toValue: 0, duration: 1000, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [handle, isMoving]);

  return handle;
}

/** A placeholder shape; `style` sets its size, radius and color. */
export function SkeletonPulse({
  pulse,
  style,
  testID = "skeleton-pulse",
}: {
  pulse: SkeletonPulseHandle;
  style: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const pulseStyle = useMemo(() => {
    const opacity = SkeletonPulseHandle.valueOf(pulse).interpolate({
      inputRange: [0, 1],
      outputRange: [0.4, 0.8],
    });
    return [style, { opacity }];
  }, [pulse, style]);
  return <Animated.View style={pulseStyle} testID={testID} />;
}
