import type { SceneFailure, SceneGraphics } from "./runtime/messages";
import { isSoftwareRenderer } from "./software-gpu";

let found: SceneFailure | "ok" | null = null;

function checkGpu(): SceneFailure | "ok" {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return "no-webgl2";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return isSoftwareRenderer(name) ? "software" : "ok";
}

/** Asked before the page loads, so a computer that cannot draw the street never shows an empty box. */
export function gpuProblem(graphics: SceneGraphics): SceneFailure | null {
  found ??= checkGpu();
  if (found === "ok") return null;
  // He can still pick a level himself on a GPU made of software.
  return found === "software" && graphics !== "auto" ? null : found;
}
