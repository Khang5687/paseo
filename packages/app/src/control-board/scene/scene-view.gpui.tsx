import { useEffect } from "react";
import type { SceneViewProps } from "./scene-view-types";

// The GPUI build has no WebView, so the street says at once that it cannot draw.
export function SceneView({ onMessage }: SceneViewProps): null {
  useEffect(() => onMessage({ type: "failed", reason: "no-webgl2" }), [onMessage]);
  return null;
}
