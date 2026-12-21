import { z } from "zod";

/*
 * The board's scene runs in a WebView (an iframe on web and desktop). The app sends these with
 * `injectJavaScript` (`postMessage` to the iframe); the page answers with
 * `ReactNativeWebView.postMessage` (`postMessage` to its parent).
 *
 * The page may start over at any time (iOS and Android kill hidden pages; the GPU can drop the
 * canvas), so it says `bridgeReady` each time it loads and the app answers with `init`.
 */

export const SceneQuality = z.enum(["low", "medium", "high"]);
export type SceneQuality = z.infer<typeof SceneQuality>;

const Labels = z.object({
  low: z.string(),
  medium: z.string(),
  high: z.string(),
  maxFps: z.string(),
  test: z.string(),
  testing: z.string(),
  noWebgl: z.string(),
});
export type SceneLabels = z.infer<typeof Labels>;

const HostMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("init"),
    visible: z.boolean(),
    quality: SceneQuality,
    capMax: z.boolean(),
    labels: Labels,
  }),
  z.object({ type: z.literal("visible"), visible: z.boolean() }),
]);

const Ms = z.number().nonnegative();

const RuntimeMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bridgeReady") }),
  /** A shop is built on a canvas: the first time, or again after the GPU dropped the last one. */
  z.object({ type: z.literal("built"), gpu: z.string(), rebuilds: z.number().int().nonnegative() }),
  /** A frame is drawn: `live` for the first animation frame after the board shows it. */
  z.object({ type: z.literal("frame"), live: z.boolean() }),
  z.object({
    type: z.literal("stats"),
    fps: z.number().nonnegative(),
    hz: z.number().positive().nullable(),
    quality: SceneQuality,
    capMax: z.boolean(),
  }),
  z.object({
    type: z.literal("test"),
    avgFps: z.number().nonnegative(),
    low1Fps: z.number().nonnegative(),
    worstMs: Ms,
    frames: z.number().int().nonnegative(),
    quality: SceneQuality,
    capMax: z.boolean(),
  }),
  z.object({ type: z.literal("touch"), p95Ms: Ms, samples: z.number().int().positive() }),
  z.object({ type: z.literal("failed"), reason: z.literal("no-webgl2") }),
]);

export type SceneHostMessage = z.infer<typeof HostMessage>;
export type SceneRuntimeMessage = z.infer<typeof RuntimeMessage>;
export type SceneTestResult = Extract<SceneRuntimeMessage, { type: "test" }>;

export function parseSceneHostMessage(value: unknown): SceneHostMessage | null {
  const parsed = HostMessage.safeParse(value);
  return parsed.success ? parsed.data : null;
}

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
