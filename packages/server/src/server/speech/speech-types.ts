import { z } from "zod";

// Providers that can do speech-to-text and turn detection.
export const SpeechProviderIdSchema = z.enum(["openai", "local"]);
export type SpeechProviderId = z.infer<typeof SpeechProviderIdSchema>;

// Voice read-back can also use ElevenLabs, which only does text-to-speech.
export const VoiceTtsProviderIdSchema = z.enum([...SpeechProviderIdSchema.options, "elevenlabs"]);
export type VoiceTtsProviderId = z.infer<typeof VoiceTtsProviderIdSchema>;

export interface RequestedSpeechProvider<Id extends string = SpeechProviderId> {
  provider: Id;
  explicit: boolean;
  enabled?: boolean;
}

export interface RequestedSpeechProviders {
  dictationStt: RequestedSpeechProvider;
  voiceTurnDetection: RequestedSpeechProvider;
  voiceStt: RequestedSpeechProvider;
  voiceTts: RequestedSpeechProvider<VoiceTtsProviderId>;
}
