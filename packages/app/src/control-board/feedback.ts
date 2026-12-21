import * as Haptics from "expo-haptics";
import { createAudioEngine, type AudioEngine } from "@/audio";
import { isWeb } from "@/constants/platform";
import { supportsTouchHaptics } from "@/constants/touch-timing";
import {
  DEFAULT_CONTROL_BOARD_SETTINGS,
  type ControlBoardSettings,
} from "@/hooks/use-settings/storage";
import { boardSoundClip, type BoardSound } from "./sounds";

// What the board plays and buzzes (docs/control-board.md). The open board pushes its settings
// here, so a keycap needs no settings hook. The chime and the click get an engine each: the
// engine plays its clips one after another, and a click should not wait behind a chime.

let settings: ControlBoardSettings = DEFAULT_CONTROL_BOARD_SETTINGS;
const engines: Partial<Record<BoardSound, AudioEngine>> = {};

const NO_CALLBACKS = {
  onCaptureData: () => {},
  onVolumeLevel: () => {},
};

function engineFor(sound: BoardSound): AudioEngine {
  const existing = engines[sound];
  if (existing) return existing;
  const engine = createAudioEngine(NO_CALLBACKS, { traceLabel: `board-${sound}` });
  engines[sound] = engine;
  return engine;
}

export function setBoardFeedbackSettings(next: ControlBoardSettings): void {
  settings = next;
}

export function playBoardSound(sound: BoardSound, options?: { force?: boolean }): void {
  if (!settings.sound && !options?.force) return;
  const clip = boardSoundClip(sound, settings.volume);
  engineFor(sound)
    .play({
      type: "audio/wav",
      size: clip.byteLength,
      arrayBuffer: async () =>
        clip.buffer.slice(clip.byteOffset, clip.byteOffset + clip.byteLength) as ArrayBuffer,
    })
    .catch((error: unknown) => {
      // A newer key press, or leaving the board, cuts the clip short; that is not a failure.
      if (error instanceof Error && error.message === "Playback stopped") return;
      console.warn(`[board] could not play the ${sound}`, error);
    });
}

/** Every keycap press: a buzz where the device can, and the click when sound is on. */
export function boardKeyPress(): void {
  if (!settings.keyClick) return;
  if (supportsTouchHaptics) void Haptics.selectionAsync().catch(() => {});
  playBoardSound("click");
}

/**
 * A browser plays sound only after the page was touched. The board calls this on every touch,
 * so a chime that comes later can play. Native needs nothing.
 */
export function unlockBoardAudio(): void {
  if (!isWeb) return;
  void engineFor("chime")
    .initialize()
    .catch(() => {});
  void engineFor("click")
    .initialize()
    .catch(() => {});
}

/** The board closed: free both engines. */
export function releaseBoardAudio(): void {
  for (const sound of ["chime", "click"] as const) {
    const engine = engines[sound];
    delete engines[sound];
    void engine?.destroy().catch(() => {});
  }
}
