export type PrimaryActionKind = "send" | "active" | "voiceMode" | "none";

/**
 * Whether the composer offers the Voice mode disc. A chat offers it once its agent exists. The
 * new-chat screen offers it before there is an agent (`startsNewChat`): the tap makes the chat
 * and starts voice in it.
 */
export function offersVoiceMode(input: {
  showVoice: boolean;
  isVoiceModeForAgent: boolean;
  hasAgent: boolean;
  startsNewChat: boolean;
}): boolean {
  if (!input.showVoice || input.isVoiceModeForAgent) return false;
  return input.hasAgent || input.startsNewChat;
}

/**
 * Whether Stop sits beside Send during a run. Waiting run results make Send usable with nothing
 * typed, and they can wait for hours: taking Stop's place would leave no way to stop the agent.
 */
export function showsStopBesideSend(input: {
  primaryActionKind: PrimaryActionKind;
  allowEmptySubmit: boolean;
  hasSendableContent: boolean;
  isAgentRunning: boolean;
}): boolean {
  return (
    input.isAgentRunning &&
    input.primaryActionKind === "send" &&
    input.allowEmptySubmit &&
    !input.hasSendableContent
  );
}

/**
 * Whether the disc sits beside the trailing button rather than in its place: beside Stop during
 * a run, and beside Send on a composer that can always send (the new-chat screen, where an empty
 * Send makes an empty workspace) while nothing is typed, the same moment a chat shows it.
 */
export function showsVoiceModeBesidePrimary(input: {
  primaryActionKind: PrimaryActionKind;
  allowEmptySubmit: boolean;
  hasSendableContent: boolean;
}): boolean {
  if (input.primaryActionKind === "active") return true;
  return input.primaryActionKind === "send" && input.allowEmptySubmit && !input.hasSendableContent;
}
