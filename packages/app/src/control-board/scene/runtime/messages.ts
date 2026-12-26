import { z } from "zod";
import type { StreetPatch } from "../street-model";

/*
 * The board's street runs in a WebView (an iframe on web and desktop). The app sends these with
 * `injectJavaScript` (`postMessage` to the iframe); the page answers with
 * `ReactNativeWebView.postMessage` (`postMessage` to its parent).
 *
 * The page may start over at any time (iOS and Android kill hidden pages; the GPU can drop the
 * canvas), so it says `bridgeReady` each time it loads and the app answers with `init`, which
 * carries the whole street. After that the app sends only the shops that changed.
 */

/** What the page draws at. */
export const SceneQuality = z.enum(["low", "medium", "high"]);
export type SceneQuality = z.infer<typeof SceneQuality>;
/** What he picked: one level, or Auto, which moves between them. */
export type SceneGraphics = SceneQuality | "auto";

export type SceneHostMessage =
  | {
      type: "init";
      visible: boolean;
      graphics: SceneGraphics;
      moving: boolean;
      street: StreetPatch;
    }
  | { type: "visible"; visible: boolean }
  | { type: "look"; graphics: SceneGraphics; moving: boolean }
  | { type: "street"; street: StreetPatch }
  /** Starts the 20 s test. */
  | { type: "test" };

const Ms = z.number().nonnegative();

const RuntimeMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bridgeReady") }),
  /** A street is built on a canvas: the first time, or again after the GPU dropped the last one. */
  z.object({ type: z.literal("built"), gpu: z.string(), rebuilds: z.number().int().nonnegative() }),
  /** A frame is drawn: `live` for the first animation frame after the board shows it. */
  z.object({ type: z.literal("frame"), live: z.boolean() }),
  z.object({
    type: z.literal("stats"),
    fps: z.number().nonnegative(),
    hz: z.number().positive().nullable(),
    quality: SceneQuality,
  }),
  z.object({
    type: z.literal("test"),
    avgFps: z.number().nonnegative(),
    low1Fps: z.number().nonnegative(),
    worstMs: Ms,
    frames: z.number().int().nonnegative(),
    quality: SceneQuality,
  }),
  z.object({ type: z.literal("touch"), p95Ms: Ms, samples: z.number().int().positive() }),
  /** He tapped a person or a shop. The app checks the id against the street it sent. */
  z.object({
    type: z.literal("tap"),
    target: z.enum(["chat", "shop"]),
    id: z.string().min(1).max(500),
  }),
  /** Escape, pressed while the page has the keyboard. */
  z.object({ type: z.literal("escape") }),
  /** The page gives up: no WebGL2, a GPU made of software, or too slow even at Low. */
  z.object({ type: z.literal("failed"), reason: z.enum(["no-webgl2", "software", "slow"]) }),
]);

export type SceneRuntimeMessage = z.infer<typeof RuntimeMessage>;
export type SceneTestResult = Extract<SceneRuntimeMessage, { type: "test" }>;
export type SceneFailure = Extract<SceneRuntimeMessage, { type: "failed" }>["reason"];

export function parseSceneRuntimeMessage(value: unknown): SceneRuntimeMessage | null {
  const parsed = RuntimeMessage.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A script that hands `message` to the page; safe inside the page's inline script. */
export function sceneInjection(message: SceneHostMessage): string {
  const payload = JSON.stringify(message)
    .replace(/<\/script/gi, "<\\/script")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `window.__PASEO_SCENE_RECEIVE__ && window.__PASEO_SCENE_RECEIVE__(${payload}); true;`;
}
