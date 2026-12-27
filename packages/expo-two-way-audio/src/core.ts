import { type PermissionResponse } from "expo-modules-core";
import ExpoTwoWayAudioModule from "./ExpoTwoWayAudioModule";
import { type StopRecordingOptions, stopRecordingOn } from "./stop-drain";

export type { StopRecordingOptions };

export async function initialize(): Promise<boolean> {
  return await ExpoTwoWayAudioModule.initialize();
}

export function playPCMData(audioData: Uint8Array): void {
  ExpoTwoWayAudioModule.playPCMData(audioData);
}

export function bypassVoiceProcessing(bypass: boolean): void {
  ExpoTwoWayAudioModule.bypassVoiceProcessing(bypass);
}

export function startRecording(): boolean {
  return ExpoTwoWayAudioModule.toggleRecording(true);
}

/**
 * Stop recording and drain any in-flight native microphone audio before resolving.
 * Aborting `options?.signal` cancels the drain wait and stops recording immediately.
 */
export function stopRecording(options?: StopRecordingOptions): Promise<void> {
  return stopRecordingOn(ExpoTwoWayAudioModule, options);
}

export function toggleRecording(val: boolean): boolean {
  return ExpoTwoWayAudioModule.toggleRecording(val);
}

/** Capture speech without treating another app's playback focus as a microphone failure. */
export function startDictation(): boolean {
  // COMPAT(dictationCapture): added after v0.11.2, remove after 2027-01-16 once
  // the native binary floor includes startDictation. Older OTA clients retain legacy capture.
  if (typeof ExpoTwoWayAudioModule.startDictation !== "function") {
    return ExpoTwoWayAudioModule.toggleRecording(true);
  }
  return ExpoTwoWayAudioModule.startDictation();
}

export function isRecording(): boolean {
  return ExpoTwoWayAudioModule.isRecording();
}

/**
 * Hand the OS audio session / audio focus back once nothing is being captured or played,
 * so other apps' audio can resume. Safe to call when already released.
 */
export function releaseAudioSession(): void {
  // COMPAT(releaseAudioSession): added in v0.2.6. An OTA JS update can land on an older
  // binary whose native module lacks this function, so probe the native object rather than
  // this wrapper (which always exists). Drop the guard once the binary floor is >= v0.2.6.
  if (typeof ExpoTwoWayAudioModule.releaseAudioSession !== "function") {
    return;
  }
  ExpoTwoWayAudioModule.releaseAudioSession();
}

export function tearDown(): void {
  ExpoTwoWayAudioModule.tearDown();
}

export function restart(): void {
  ExpoTwoWayAudioModule.restart();
}

export async function getMicrophonePermissionsAsync(): Promise<PermissionResponse> {
  return ExpoTwoWayAudioModule.getMicrophonePermissionsAsync();
}

export async function requestMicrophonePermissionsAsync(): Promise<PermissionResponse> {
  return ExpoTwoWayAudioModule.requestMicrophonePermissionsAsync();
}

export function getMicrophoneModeIOS() {
  return ExpoTwoWayAudioModule.getMicrophoneModeIOS();
}

export function setMicrophoneModeIOS() {
  return ExpoTwoWayAudioModule.setMicrophoneModeIOS();
}

export function isPlaying(): boolean {
  return ExpoTwoWayAudioModule.isPlaying();
}

export function stopPlayback(): void {
  ExpoTwoWayAudioModule.stopPlayback();
}

export function pausePlayback(): void {
  ExpoTwoWayAudioModule.pausePlayback();
}

export function resumePlayback(): void {
  ExpoTwoWayAudioModule.resumePlayback();
}

export type MicrophoneRouteKind = "phone" | "bluetooth" | "wired" | "usb" | "hearing_aid";

export interface MicrophoneRoute {
  /** Stays the same when the device reconnects; this is what the remembered pick stores. */
  key: string;
  kind: MicrophoneRouteKind;
  name: string;
}

export interface MicrophoneRoutes {
  routes: MicrophoneRoute[];
  /** The remembered pick, or null for automatic. It may name a device that is not connected. */
  preferredKey: string | null;
  preferredName: string | null;
  /** The route in use while capturing or playing, else the one the next session would use. */
  activeKey: string | null;
}

/**
 * The microphones voice and dictation can use, Android only. Null on iOS (the OS owns the route),
 * on a binary without the picker, and before `initialize()`.
 */
export function getMicrophoneRoutes(): MicrophoneRoutes | null {
  if (typeof ExpoTwoWayAudioModule.getMicrophoneRoutes !== "function") {
    return null;
  }
  return ExpoTwoWayAudioModule.getMicrophoneRoutes();
}

/** Remember a connected route as this phone's microphone; null goes back to automatic. */
export function setPreferredMicrophone(key: string | null): boolean {
  if (typeof ExpoTwoWayAudioModule.setPreferredMicrophone !== "function") {
    return false;
  }
  return ExpoTwoWayAudioModule.setPreferredMicrophone(key);
}

/** How voice capture is set up on this phone (Android). Read at each voice start. */
export interface CaptureSettings {
  /** The phone's call noise suppressor. Off by default: on some phones it drops quiet words. */
  noiseFilter: boolean;
  /** The call microphone source (VOICE_COMMUNICATION). Off uses the speech recognition source. */
  callMic: boolean;
}

/** Null on iOS and on a binary without the setting. */
export function getCaptureSettings(): CaptureSettings | null {
  if (typeof ExpoTwoWayAudioModule.getCaptureSettings !== "function") {
    return null;
  }
  return ExpoTwoWayAudioModule.getCaptureSettings();
}

/** Saves the given settings; the next voice start uses them. */
export function setCaptureSettings(patch: Partial<CaptureSettings>): boolean {
  if (typeof ExpoTwoWayAudioModule.setCaptureSettings !== "function") {
    return false;
  }
  return ExpoTwoWayAudioModule.setCaptureSettings(patch.noiseFilter ?? null, patch.callMic ?? null);
}

export interface CaptureEffectInfo {
  /** "on", "off" or "unavailable". */
  state: string;
  implementor?: string;
  /** The platform had already attached and enabled it before the app touched it. */
  wasOn?: boolean;
  /** The app's handle could change it. */
  control?: boolean;
}

/** What the running voice capture used: the mic source and its effects. */
export interface CaptureInfo {
  source: string;
  route: string | null;
  echoCanceler: CaptureEffectInfo;
  noiseSuppressor: CaptureEffectInfo;
  gainControl: CaptureEffectInfo;
}

/** Null on iOS, on a binary without it, and while voice capture is not running. */
export function getCaptureInfo(): CaptureInfo | null {
  if (typeof ExpoTwoWayAudioModule.getCaptureInfo !== "function") {
    return null;
  }
  return ExpoTwoWayAudioModule.getCaptureInfo();
}

export interface WakeWordStats {
  frames: number;
  averageMs: number;
  maxMs: number;
  dropped: number;
}

/**
 * Android: run "Hey Jarvis" on the voice capture (hits arrive as `onWakeWord`). False when this
 * binary has no detector, the models fail to load, or before `initialize()`.
 */
export function setWakeWord(enabled: boolean, threshold: number): boolean {
  if (typeof ExpoTwoWayAudioModule.setWakeWord !== "function") {
    return false;
  }
  return ExpoTwoWayAudioModule.setWakeWord(enabled, threshold);
}

/** Whether this binary has the native "Hey Jarvis" detector. */
export function hasWakeWord(): boolean {
  return typeof ExpoTwoWayAudioModule.setWakeWord === "function";
}

/** Android: why the last wake word start or scoring run failed; null when none did. */
export function getWakeWordError(): string | null {
  if (typeof ExpoTwoWayAudioModule.getWakeWordError !== "function") {
    return null;
  }
  return ExpoTwoWayAudioModule.getWakeWordError() ?? null;
}

/** Scoring cost so far: frames scored, milliseconds per 80 ms frame, frames dropped. */
export function getWakeWordStats(): WakeWordStats | null {
  if (typeof ExpoTwoWayAudioModule.getWakeWordStats !== "function") {
    return null;
  }
  return ExpoTwoWayAudioModule.getWakeWordStats();
}
