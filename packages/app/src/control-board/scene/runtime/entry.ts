import { refreshRateHz, summarizeFrames, summarizeTouch } from "../stats";
import type { StreetPatch, StreetShop } from "../street-model";
import { isSoftwareRenderer } from "../software-gpu";
import type { SceneGraphics, SceneHostMessage, SceneRuntimeMessage } from "./messages";
import { createStreet, type Street, type StreetStat, type StreetView } from "./street.js";

// The street's page: builds the street the app sent, draws one frame while hidden so the board
// opens warm, and draws live only while the board shows it. docs/control-board.md, "The street".

declare global {
  interface Window {
    ReactNativeWebView?: {
      postMessage?: (data: string) => void;
    };
    __PASEO_SCENE_RECEIVE__?: (message: unknown) => void;
  }
}

const RETRY_MS = 1000;
/** New signs wait this long for more, so a board that fills up makes one new street, not ten. */
const REBUILD_MS = 700;
/** The hand-made shops; they stand there, shut, even with no project at all. */
const MIN_SPOTS = 3;

function sendToHost(message: SceneRuntimeMessage): void {
  window.ReactNativeWebView?.postMessage?.(JSON.stringify(message));
  if (window.parent !== window) window.parent.postMessage(message, "*");
}

const root = document.getElementById("scene") as HTMLDivElement;
let street: Street | null = null;
let canvas: HTMLCanvasElement | null = null;
let started = false;
let visible = false;
let graphics: SceneGraphics = "auto";
let moving = true;
let rebuilds = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

const shops = new Map<string, StreetShop>();
let weather: StreetPatch["weather"] = "rain";
let drones = 0;
/** The signs the standing street was built with, and what it was last told. */
let builtSigns = "";
let told: StreetView | null = null;

function shouldDraw(): boolean {
  return visible && document.visibilityState === "visible";
}

function currentView(): StreetView {
  let spots = MIN_SPOTS;
  for (const shop of shops.values()) spots = Math.max(spots, shop.spot + 1);
  const list: StreetView["shops"] = Array.from({ length: spots }, () => null);
  for (const shop of shops.values()) list[shop.spot] = shop;
  return { shops: list, weather, drones };
}

function signsOf(view: StreetView): string[] {
  return view.shops.map((shop) => shop?.sign ?? "");
}

function onStat(stat: StreetStat): void {
  if (stat.type === "stats") {
    sendToHost({
      type: "stats",
      fps: Math.round(stat.fps * 10) / 10,
      hz: refreshRateHz(stat.rafGaps),
      quality: stat.q,
    });
    return;
  }
  if (stat.type === "test-done") {
    const summary = summarizeFrames(stat.dts);
    if (summary) sendToHost({ type: "test", ...summary, quality: stat.q });
    return;
  }
  const touch = summarizeTouch(stat.delays);
  if (touch) sendToHost({ type: "touch", ...touch });
}

/* Keys at the edges: how many shops ask outside the picture on that side; a tap goes to the nearest. */
function edgeKey(side: "left" | "right"): (spots: number[]) => void {
  const button = document.createElement("button");
  button.type = "button";
  button.tabIndex = -1;
  button.className = `edge ${side}`;
  button.hidden = true;
  let nearest = 0;
  button.addEventListener("click", () => street?.glance(nearest));
  root.append(button);
  return (spots) => {
    button.hidden = spots.length === 0;
    if (spots.length === 0) return;
    // Spots run left to right along the street.
    nearest = side === "left" ? spots[spots.length - 1] : spots[0];
    button.textContent = side === "left" ? `‹ ${spots.length}` : `${spots.length} ›`;
  };
}
const setLeft = edgeKey("left");
const setRight = edgeKey("right");
function onEdges(left: number[], right: number[]): void {
  setLeft(left);
  setRight(right);
}

type Gpu = "ok" | "no-webgl2" | "software";
let software = false;
function checkGpu(): Gpu {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return "no-webgl2";
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return isSoftwareRenderer(String(name)) ? "software" : "ok";
  } catch {
    return "no-webgl2";
  }
}

function scheduleBuild(delay: number): void {
  clearTimeout(retryTimer ?? undefined);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    build();
  }, delay);
}

/** Makes the street for the shops of now. The old one stays on screen until the new one has drawn. */
function build(): void {
  const view = currentView();
  const signs = signsOf(view);
  const old = street;
  const oldCanvas = canvas;
  const next = document.createElement("canvas");
  next.className = "street";
  if (oldCanvas) oldCanvas.after(next);
  else root.prepend(next);
  let made: Street;
  try {
    made = createStreet(next, {
      signs,
      quality: graphics,
      moving,
      software,
      camera: old?.camera ?? null,
      onStat,
      onFrame: (live) => sendToHost({ type: "frame", live }),
      onTap: (target, id) => sendToHost({ type: "tap", target, id }),
      onEdges,
      onSlow: () => sendToHost({ type: "failed", reason: "slow" }),
    });
  } catch {
    next.remove();
    // The GPU comes back on its own after it dropped a canvas.
    scheduleBuild(RETRY_MS);
    return;
  }
  next.addEventListener("webglcontextlost", onContextLost, false);
  // First as it was, then as it is: what is new since the old street still counts as news.
  if (told) made.apply(told, true);
  made.apply(view, told === null);
  told = view;
  builtSigns = signs.join("|");
  street = made;
  canvas = next;
  sendToHost({ type: "built", gpu: made.gpu, rebuilds });
  made.drawOnce();
  if (old) {
    oldCanvas?.removeEventListener("webglcontextlost", onContextLost);
    old.dispose();
    oldCanvas?.remove();
  }
  if (shouldDraw()) made.resume();
}

function onContextLost(event: Event): void {
  event.preventDefault();
  if (event.target !== canvas) return;
  const lost = street;
  street = null;
  canvas?.removeEventListener("webglcontextlost", onContextLost);
  try {
    lost?.dispose();
  } catch {
    // The context is gone; there is nothing left to free.
  }
  canvas?.remove();
  canvas = null;
  rebuilds += 1;
  scheduleBuild(50);
}

function applyVisible(): void {
  if (!street) return;
  if (shouldDraw()) street.resume();
  else street.pause();
}

function takePatch(patch: StreetPatch): void {
  for (const id of patch.gone) shops.delete(id);
  for (const shop of patch.shops) shops.set(shop.id, shop);
  weather = patch.weather;
  drones = patch.drones;
}

function applyStreet(patch: StreetPatch): void {
  takePatch(patch);
  if (!street) return;
  const view = currentView();
  if (signsOf(view).join("|") !== builtSigns) {
    if (!retryTimer) scheduleBuild(REBUILD_MS);
    return;
  }
  street.apply(view, false);
  told = view;
}

function start(message: Extract<SceneHostMessage, { type: "init" }>): void {
  // init: once per page load.
  if (started) return;
  started = true;
  ({ visible, graphics, moving } = message);
  takePatch(message.street);
  const gpu = checkGpu();
  // Auto does not try a GPU made of software; he can still pick a level himself.
  if (gpu === "no-webgl2" || (gpu === "software" && graphics === "auto")) {
    sendToHost({ type: "failed", reason: gpu });
    return;
  }
  software = gpu === "software";
  build();
}

// Only the app writes to this page, so a look at the type is enough; zod would add 130 KB to the page.
const TYPES = new Set(["init", "visible", "look", "street", "test"]);
function receive(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  if (!TYPES.has(String((value as { type?: unknown }).type))) return;
  const message = value as SceneHostMessage;
  switch (message.type) {
    case "init":
      start(message);
      return;
    case "visible":
      visible = message.visible;
      applyVisible();
      return;
    case "look":
      ({ graphics, moving } = message);
      street?.setQ(graphics);
      street?.setMoving(moving);
      return;
    case "street":
      applyStreet(message.street);
      return;
    case "test":
      if (street && !street.testing) street.startTest();
  }
}

window.__PASEO_SCENE_RECEIVE__ = receive;
window.addEventListener("message", (event) => {
  if (event.source === window.parent && window.parent !== window) receive(event.data);
});
document.addEventListener("visibilitychange", applyVisible);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") sendToHost({ type: "escape" });
});

sendToHost({ type: "bridgeReady" });
