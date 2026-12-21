import { refreshRateHz, summarizeFrames, summarizeTouch } from "../stats";
import type { SceneHostMessage, SceneLabels, SceneQuality, SceneRuntimeMessage } from "./messages";
import { createShop, type Shop, type ShopStat } from "./shop.js";

// The scene page: builds the shop, draws one frame while hidden so the board opens warm, and draws
// live only while the board shows it. docs/control-board.md, "Scene (test)".

declare global {
  interface Window {
    ReactNativeWebView?: {
      postMessage?: (data: string) => void;
    };
    __PASEO_SCENE_RECEIVE__?: (message: unknown) => void;
  }
}

const TEST_SECONDS = 20;
const RETRY_MS = 1000;
const QUALITIES: SceneQuality[] = ["low", "medium", "high"];

function sendToHost(message: SceneRuntimeMessage): void {
  window.ReactNativeWebView?.postMessage?.(JSON.stringify(message));
  if (window.parent !== window) window.parent.postMessage(message, "*");
}

const root = document.getElementById("scene") as HTMLDivElement;
let shop: Shop | null = null;
let canvas: HTMLCanvasElement | null = null;
let visible = false;
let quality: SceneQuality = "medium";
let capMax = false;
let labels: SceneLabels | null = null;
let rebuilds = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let testTimer: ReturnType<typeof setInterval> | null = null;
const hud = {
  quality: new Map<SceneQuality, HTMLButtonElement>(),
  cap: null as HTMLButtonElement | null,
  test: null as HTMLButtonElement | null,
};

function shouldDraw(): boolean {
  return visible && document.visibilityState === "visible";
}

function onStat(stat: ShopStat): void {
  if (stat.type === "stats") {
    sendToHost({
      type: "stats",
      fps: Math.round(stat.fps * 10) / 10,
      hz: refreshRateHz(stat.rafGaps),
      quality: stat.q,
      capMax: stat.capMax,
    });
    return;
  }
  if (stat.type === "test-done") {
    stopTestTimer();
    const summary = summarizeFrames(stat.dts);
    if (summary) sendToHost({ type: "test", ...summary, quality: stat.q, capMax: stat.capMax });
    return;
  }
  const touch = summarizeTouch(stat.delays);
  if (touch) sendToHost({ type: "touch", ...touch });
}

function onFrame(live: boolean): void {
  if (canvas) canvas.style.opacity = "1";
  sendToHost({ type: "frame", live });
}

function supportsWebgl2(): boolean {
  try {
    return document.createElement("canvas").getContext("webgl2") !== null;
  } catch {
    return false;
  }
}

function scheduleBuild(delay: number): void {
  clearTimeout(retryTimer ?? undefined);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    build();
  }, delay);
}

function build(): void {
  if (shop) return;
  const next = document.createElement("canvas");
  next.className = "shop";
  next.addEventListener("webglcontextlost", onContextLost, false);
  root.prepend(next);
  try {
    shop = createShop(next, { quality, capMax, onStat, onFrame });
  } catch {
    next.remove();
    // The first time with no WebGL2 at all: say so once. After a lost context the GPU comes back on its own.
    if (rebuilds === 0 && !supportsWebgl2()) {
      sendToHost({ type: "failed", reason: "no-webgl2" });
      showNoWebgl();
      return;
    }
    scheduleBuild(RETRY_MS);
    return;
  }
  canvas = next;
  sendToHost({ type: "built", gpu: shop.gpu, rebuilds });
  shop.drawOnce();
  if (shouldDraw()) shop.resume();
}

function onContextLost(event: Event): void {
  event.preventDefault();
  const lost = shop;
  shop = null;
  stopTestTimer();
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
  if (!shop) return;
  if (shouldDraw()) shop.resume();
  else shop.pause();
}

function showNoWebgl(): void {
  const note = document.createElement("p");
  note.className = "note";
  note.textContent = labels?.noWebgl ?? "";
  root.append(note);
}

function stopTestTimer(): void {
  clearInterval(testTimer ?? undefined);
  testTimer = null;
  if (hud.test && labels) {
    hud.test.textContent = labels.test;
    hud.test.disabled = false;
  }
}

function startTest(): void {
  if (!shop || shop.testing || !labels) return;
  shop.startTest();
  const started = performance.now();
  const button = hud.test;
  const text = labels.testing;
  if (!button) return;
  button.disabled = true;
  const tick = () => {
    const left = Math.max(0, TEST_SECONDS - Math.floor((performance.now() - started) / 1000));
    button.textContent = text.replace("{{seconds}}", String(left));
  };
  tick();
  testTimer = setInterval(tick, 250);
}

function setQuality(next: SceneQuality): void {
  quality = next;
  shop?.setQ(next);
  for (const [name, button] of hud.quality)
    button.setAttribute("aria-pressed", String(name === next));
}

function toggleCap(): void {
  capMax = !capMax;
  shop?.setCapMax(capMax);
  hud.cap?.setAttribute("aria-pressed", String(capMax));
}

function hudButton(text: string, onPress: () => void, pressed?: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
  button.addEventListener("click", onPress);
  return button;
}

function buildHud(text: SceneLabels): void {
  const bar = document.createElement("div");
  bar.className = "hud";
  for (const name of QUALITIES) {
    const button = hudButton(text[name], () => setQuality(name), name === quality);
    hud.quality.set(name, button);
    bar.append(button);
  }
  hud.cap = hudButton(text.maxFps, toggleCap, capMax);
  hud.test = hudButton(text.test, startTest);
  bar.append(hud.cap, hud.test);
  root.append(bar);
}

// Only the app writes to this page, so a shape check is enough; zod would add 130 KB to the page.
function readHostMessage(value: unknown): SceneHostMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as { type?: unknown; visible?: unknown; labels?: unknown };
  if (message.type === "visible" && typeof message.visible === "boolean") {
    return value as SceneHostMessage;
  }
  if (message.type === "init" && typeof message.labels === "object" && message.labels !== null) {
    return value as SceneHostMessage;
  }
  return null;
}

function receive(value: unknown): void {
  const message = readHostMessage(value);
  if (!message) return;
  if (message.type === "visible") {
    visible = message.visible;
    applyVisible();
    return;
  }
  // init: once per page load.
  if (labels) return;
  visible = message.visible;
  quality = message.quality;
  capMax = message.capMax;
  labels = message.labels;
  buildHud(message.labels);
  build();
}

window.__PASEO_SCENE_RECEIVE__ = receive;
window.addEventListener("message", (event) => {
  if (event.source === window.parent && window.parent !== window) receive(event.data);
});
document.addEventListener("visibilitychange", applyVisible);

sendToHost({ type: "bridgeReady" });
