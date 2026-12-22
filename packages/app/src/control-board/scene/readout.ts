import type { SceneEntryKind } from "./host-model";
import type { SceneQuality, SceneTestResult } from "./runtime/messages";
import { summarizeEntries, type EntrySummary, type TouchSummary } from "./stats";

// The street's speed numbers and the one line the Copy key gives (docs/control-board.md, "The street").

export interface SceneNumbers {
  /** Press on Board (or the scene showing) to the page's first live frame, in ms, oldest first. */
  entries: Record<SceneEntryKind, number[]>;
  gpu: string | null;
  fpsNow: number | null;
  hz: number | null;
  quality: SceneQuality;
  test: SceneTestResult | null;
  touch: TouchSummary | null;
  /** Times the page made the street again after the GPU dropped its canvas. */
  rebuilds: number;
  /** Times the system killed the page and the app loaded it again. */
  reloads: number;
}

export const EMPTY_SCENE_NUMBERS: SceneNumbers = {
  entries: { warm: [], cold: [] },
  gpu: null,
  fpsNow: null,
  hz: null,
  quality: "medium",
  test: null,
  touch: null,
  rebuilds: 0,
  reloads: 0,
};

/** Entries kept per kind; enough for a median, small enough to stay in memory. */
const MAX_ENTRIES = 50;

export function addSceneEntry(
  numbers: SceneNumbers,
  kind: SceneEntryKind,
  ms: number,
): SceneNumbers {
  const kept = [...numbers.entries[kind], ms].slice(-MAX_ENTRIES);
  return { ...numbers, entries: { ...numbers.entries, [kind]: kept } };
}

function entryText(summary: EntrySummary | null): string {
  if (!summary) return "none yet";
  return `median ${summary.medianMs} ms, last ${summary.lastMs} ms, ${summary.count} entries`;
}

export interface SceneCopyContext {
  device: string;
  /** Board layout and window size, as `wide 1180x820`. */
  layout: string | null;
}

/** Everything the readout shows, as one line to paste to an agent. Always English: it is data, not UI. */
export function sceneCopyLine(numbers: SceneNumbers, context: SceneCopyContext): string {
  const parts = [
    "Paseo street test",
    `device: ${context.device}`,
    `layout: ${context.layout ?? "unknown"}`,
    `GPU: ${numbers.gpu ?? "unknown"}`,
    `entry warm: ${entryText(summarizeEntries(numbers.entries.warm))}`,
    `entry cold: ${entryText(summarizeEntries(numbers.entries.cold))}`,
  ];
  const test = numbers.test;
  parts.push(
    test
      ? `20 s run (${test.quality}): avg ${test.avgFps} fps, 1% low ${test.low1Fps} fps, worst ${test.worstMs} ms, ${test.frames} frames`
      : "20 s run: not run",
  );
  parts.push(
    numbers.fpsNow === null ? "fps now: none" : `fps now: ${numbers.fpsNow} (${numbers.quality})`,
  );
  parts.push(`screen: ${numbers.hz === null ? "unknown" : `${numbers.hz} Hz`}`);
  parts.push(
    numbers.touch
      ? `touch to motion 95%: ${numbers.touch.p95Ms} ms over ${numbers.touch.samples} moves`
      : "touch to motion: no pan yet",
  );
  parts.push(`page restarts: ${numbers.reloads}, GPU rebuilds: ${numbers.rebuilds}`);
  parts.push(
    "fps, screen and touch measured inside the page only; entry is the press on Board to the page's first live frame",
  );
  return parts.join(" | ");
}
