import type { TFunction } from "i18next";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import type { SendBehavior } from "@/hooks/use-settings/storage";

const SEND_ACTION_KEYS = {
  interrupt: "composer.input.sendAndInterrupt",
  steer: "composer.input.sendAndSteer",
  queue: "composer.input.queueMessage",
} as const satisfies Record<SendBehavior, string>;

/** What a send does while the agent works, in words. */
export function sendActionText(action: SendBehavior, t: TFunction): string {
  return t(SEND_ACTION_KEYS[action]);
}

export function longPressHint(action: SendBehavior, t: TFunction): string {
  return t(LONG_PRESS_HINT_KEYS[action]);
}

export function resolveSubmitAccessibilityLabel(input: {
  submitButtonAccessibilityLabel: string | undefined;
  canPressLoadingButton: boolean;
  defaultActionQueues: boolean;
  defaultSendBehavior: SendBehavior;
  sendNowBehavior: ActiveTurnBehavior;
  isAgentRunning: boolean;
  t: TFunction;
}): string {
  if (input.submitButtonAccessibilityLabel) return input.submitButtonAccessibilityLabel;
  if (input.canPressLoadingButton) return input.t("composer.input.interruptAgent");
  if (input.defaultActionQueues) return sendActionText("queue", input.t);
  if (input.isAgentRunning) {
    const behavior =
      input.defaultSendBehavior === "queue" ? input.sendNowBehavior : input.defaultSendBehavior;
    return sendActionText(behavior, input.t);
  }
  return input.t("composer.input.sendMessage");
}

const LONG_PRESS_HINT_KEYS = {
  interrupt: "composer.input.longPressToInterrupt",
  steer: "composer.input.longPressToSteer",
  queue: "composer.input.longPressToQueue",
} as const satisfies Record<SendBehavior, string>;

export function resolveSubmitAccessibilityHint(input: {
  canPressLoadingButton: boolean;
  alternateSendAction: SendBehavior | null;
  t: TFunction;
}): string | undefined {
  if (input.canPressLoadingButton || !input.alternateSendAction) return undefined;
  return longPressHint(input.alternateSendAction, input.t);
}

export function resolveVoiceAccessibilityLabel(input: {
  isRealtimeVoiceForCurrentAgent: boolean;
  isMuted: boolean;
  isDictating: boolean;
  t: TFunction;
}): string {
  if (input.isRealtimeVoiceForCurrentAgent) {
    return input.isMuted
      ? input.t("composer.voice.unmuteVoiceMode")
      : input.t("composer.voice.muteVoiceMode");
  }
  if (input.isDictating) return input.t("composer.voice.stopDictation");
  return input.t("composer.voice.startDictation");
}

export function resolveVoiceTooltipText(input: {
  isRealtimeVoiceForCurrentAgent: boolean;
  isMuted: boolean;
  t: TFunction;
}): string {
  if (input.isRealtimeVoiceForCurrentAgent) {
    return input.isMuted
      ? input.t("composer.voice.unmuteVoice")
      : input.t("composer.voice.muteVoice");
  }
  return input.t("composer.voice.dictation");
}

export function resolveSendTooltipLabel(input: {
  submitButtonAccessibilityLabel: string | undefined;
  defaultActionQueues: boolean;
  t: TFunction;
}): string {
  if (input.submitButtonAccessibilityLabel) return input.submitButtonAccessibilityLabel;
  return input.defaultActionQueues
    ? input.t("composer.input.queue")
    : input.t("composer.input.send");
}
