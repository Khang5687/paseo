// Types for street.js. The app does not type-check plain JavaScript, so entry.ts reads the street through these.
import type { StreetShop, StreetWeather } from "../street-model";
import type { SceneGraphics, SceneQuality } from "./messages";

export type StreetStat =
  | {
      type: "stats";
      /** Frames drawn over the last second. */
      fps: number;
      /** Gaps between every animation-frame callback in that second, drawn or skipped. */
      rafGaps: number[];
      q: SceneQuality;
    }
  | { type: "test-done"; dts: number[]; q: SceneQuality }
  | { type: "touch"; delays: number[] };

export interface StreetCamera {
  x: number;
  y: number;
  d: number;
  p: number;
}

export interface StreetHooks {
  /** The neon word of every spot, '' for a spot no project has. Three spots at least. */
  signs: string[];
  quality: SceneGraphics;
  moving: boolean;
  /** The GPU is made of software: a few frames a second, so the board's keys still answer. */
  software: boolean;
  /** Where he had moved the camera, carried over to a street that is made again. */
  camera: StreetCamera | null;
  onStat: (stat: StreetStat) => void;
  /** After a frame is drawn: `live` for the first animation frame after resume(), not for drawOnce(). */
  onFrame: (live: boolean) => void;
  onTap: (target: "chat" | "shop", id: string) => void;
  /** Spots with a chat that asks, outside the picture on each side. */
  onEdges: (left: number[], right: number[]) => void;
  /** Auto reached Low and this device still cannot keep up. */
  onSlow: () => void;
}

export interface StreetView {
  shops: (StreetShop | null)[];
  weather: StreetWeather;
  drones: number;
}

export interface Street {
  apply: (view: StreetView, first: boolean) => void;
  drawOnce: () => void;
  resume: () => void;
  pause: () => void;
  dispose: () => void;
  setQ: (quality: SceneGraphics) => void;
  setMoving: (on: boolean) => void;
  startTest: () => void;
  /** Glides to the shop at a spot. */
  glance: (spot: number) => void;
  readonly camera: StreetCamera | null;
  readonly testing: boolean;
  readonly gpu: string;
}

export function createStreet(canvas: HTMLCanvasElement, hooks: StreetHooks): Street;
