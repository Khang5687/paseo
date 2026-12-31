import { useHostFeature } from "@/runtime/host-features";
import { isWakeWordSupported } from "./wake-word-detector";

/** The host stores the "Hey Jarvis" switch; this device must run the detector (not iOS yet). */
export function useWakeWordSupported(serverId: string): boolean {
  return useHostFeature(serverId, "voiceWakeWord") && isWakeWordSupported();
}
