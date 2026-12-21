// Types for shop.js, the three.js shop copied from the model-compare page. The app does not type-check
// plain JavaScript, so the page's entry reads the shop through these.

export type ShopQuality = "low" | "medium" | "high";

export const QUALITY_NAMES: readonly ShopQuality[];

export type ShopStat =
  | {
      type: "stats";
      /** Frames drawn over the last second. */
      fps: number;
      /** Gaps between every animation-frame callback in that second, drawn or skipped. */
      rafGaps: number[];
      w: number;
      h: number;
      q: ShopQuality;
      capMax: boolean;
    }
  | { type: "test-done"; dts: number[]; q: ShopQuality; capMax: boolean }
  | { type: "touch"; delays: number[] };

export interface ShopHooks {
  quality: ShopQuality;
  capMax: boolean;
  onStat: (stat: ShopStat) => void;
  /** After a frame is drawn: `live` for the first animation frame after resume(), not for drawOnce(). */
  onFrame: (live: boolean) => void;
}

export interface Shop {
  drawOnce: () => void;
  resume: () => void;
  pause: () => void;
  dispose: () => void;
  setQ: (quality: ShopQuality) => void;
  setCapMax: (on: boolean) => void;
  startTest: () => void;
  event: (name: "ask" | "done" | "storm" | "calm") => void;
  readonly q: ShopQuality;
  readonly capMax: boolean;
  readonly testing: boolean;
  readonly gpu: string;
}

export function createShop(canvas: HTMLCanvasElement, hooks: ShopHooks): Shop;
