import type { SceneFailure, SceneGraphics } from "./runtime/messages";

/** A phone or tablet has a real GPU; its page still checks for itself. */
export function gpuProblem(_graphics: SceneGraphics): SceneFailure | null {
  return null;
}
