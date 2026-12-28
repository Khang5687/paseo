import type { EventSubscription } from "expo-modules-core";
import ExpoTwoWayAudioModule from "./ExpoTwoWayAudioModule";

export interface MicrophoneDataEvent {
  data: Uint8Array;
}

export interface VolumeLevelEvent {
  data: number;
}

export interface RecordingChangeEvent {
  data: boolean;
}

export interface AudioInterruptionEvent {
  data: string;
}

export interface WakeWordEvent {
  score: number;
  lagMs: number;
}

export interface WakeWordErrorEvent {
  message: string;
}

export interface ExpoTwoWayAudioEventMap {
  onMicrophoneData: MicrophoneDataEvent;
  onInputVolumeLevelData: VolumeLevelEvent;
  onOutputVolumeLevelData: VolumeLevelEvent;
  onRecordingChange: RecordingChangeEvent;
  onAudioInterruption: AudioInterruptionEvent;
  /** Android: a microphone connected or disconnected, or the pick changed. Re-read the routes. */
  onMicrophoneRoutesChange: Record<string, never>;
  /**
   * Android: "Hey Jarvis" heard on the voice capture. `lagMs` is how much audio was captured after
   * the frame that fired, by the time the hit was scored.
   */
  onWakeWord: WakeWordEvent;
  /** Android: scoring failed and the detector turned itself off. Sent once per start. */
  onWakeWordError: WakeWordErrorEvent;
}

// These are useful for defining `useCallback` types inline
export type MicrophoneDataCallback = (event: MicrophoneDataEvent) => void;
export type VolumeLevelCallback = (event: VolumeLevelEvent) => void;
export type RecordingChangeCallback = (event: RecordingChangeEvent) => void;
export type AudioInterruptionCallback = (event: AudioInterruptionEvent) => void;

export function addExpoTwoWayAudioEventListener<K extends keyof ExpoTwoWayAudioEventMap>(
  eventName: K,
  handler: (ev: ExpoTwoWayAudioEventMap[K]) => void,
): EventSubscription {
  return ExpoTwoWayAudioModule.addListener(eventName, handler);
}
