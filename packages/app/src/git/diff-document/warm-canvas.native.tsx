import { Canvas, matchFont, Text } from "@shopify/react-native-skia";

const canvasStyle = {
  position: "absolute",
  right: 0,
  bottom: 0,
  width: 8,
  height: 8,
  opacity: 0.01,
} as const;

/** Draws one letter once, so the graphics a diff needs are set up before the first diff opens. */
export function WarmDiffCanvas() {
  return (
    <Canvas pointerEvents="none" style={canvasStyle}>
      <Text x={0} y={8} text="a" font={matchFont({ fontFamily: "monospace", fontSize: 8 })} />
    </Canvas>
  );
}
