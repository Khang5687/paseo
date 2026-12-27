// Types for auto.js, which the app does not type-check.
import type { SceneQuality } from "./messages";

export type AutoNews =
  | { probe: true; fps: number }
  | { to: SceneQuality; why: "slow" | "smooth" }
  | { cap: number }
  | { advise: "off" };

export class AutoLevel {
  constructor(fps: Record<SceneQuality, number>, start?: SceneQuality);
  readonly level: SceneQuality;
  settle(now: number): void;
  frame(now: number, dt: number, tick: number): AutoNews | null;
  probed(now: number, idle: number, fps: number): AutoNews | null;
}
