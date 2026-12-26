import { z } from "zod";

// Providers that can do speech-to-text and turn detection.
export const SpeechProviderIdSchema = z.enum(["openai", "local"]);
export type SpeechProviderId = z.infer<typeof SpeechProviderIdSchema>;

// Voice read-back can also use ElevenLabs or Mistral Voxtral text-to-speech.
export const VoiceTtsProviderIdSchema = z.enum([
  ...SpeechProviderIdSchema.options,
  "elevenlabs",
  "mistral",
]);
export type VoiceTtsProviderId = z.infer<typeof VoiceTtsProviderIdSchema>;

// Speech-to-text can also use ElevenLabs Scribe or Mistral Voxtral, with the local model behind
// it. Turn detection cannot.
export const SttProviderIdSchema = z.enum([
  ...SpeechProviderIdSchema.options,
  "elevenlabs",
  "mistral",
]);
export type SttProviderId = z.infer<typeof SttProviderIdSchema>;

export interface RequestedSpeechProvider<Id extends string = SpeechProviderId> {
  provider: Id;
  explicit: boolean;
  enabled?: boolean;
}

export interface RequestedSpeechProviders {
  dictationStt: RequestedSpeechProvider<SttProviderId>;
  voiceTurnDetection: RequestedSpeechProvider;
  voiceStt: RequestedSpeechProvider<SttProviderId>;
  voiceTts: RequestedSpeechProvider<VoiceTtsProviderId>;
}
