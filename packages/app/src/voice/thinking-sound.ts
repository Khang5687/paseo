import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";

/**
 * Whether the repeating waiting tone may play on a host.
 *
 * A host that has the setting plays it only when `features.voiceMode.thinkingSound` is `true`;
 * until its config has loaded the answer is "off", so a slow load never lets the tone through.
 * A host without the setting keeps the old behavior: the tone plays.
 */
export function resolveThinkingSoundEnabled(input: {
  supported: boolean;
  config: MutableDaemonConfig | null;
}): boolean {
  if (!input.supported) {
    return true;
  }
  return input.config?.features?.voiceMode?.thinkingSound === true;
}
