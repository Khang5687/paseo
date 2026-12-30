import { useCallback } from "react";
import type { GestureResponderEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { longPressHint, sendActionText } from "@/composer/input/labels";
import { useSendPresses } from "@/composer/input/use-send-presses";
import { useSendTapGuard } from "@/composer/input/use-send-tap-guard";
import { useWorkingChatSendActions, type SendPress } from "@/composer/send-to-chat";

export interface AnswersSendButton {
  onPress: (event: GestureResponderEvent) => void;
  onLongPress: (event: GestureResponderEvent) => void;
  accessibilityLabel: string;
  accessibilityHint: string | undefined;
}

/**
 * A button that sends answers as the message box's Send does: a tap follows the Send setting, a
 * hold does the other one while the agent works. `label` is what the button shows; a screen reader
 * also hears what the tap and the hold do.
 */
export function useAnswersSend({
  chats,
  label,
  onSend,
}: {
  /** Where the answers go. */
  chats: readonly { serverId: string; agentId: string }[];
  label: string;
  onSend: (press: SendPress) => void;
}): AnswersSendButton {
  const { t } = useTranslation();
  const actions = useWorkingChatSendActions(chats);
  const guard = useSendTapGuard();
  const presses = useSendPresses({
    guard,
    holdDiffers: actions !== null,
    onTap: useCallback(() => onSend("tap"), [onSend]),
    onHold: useCallback(() => onSend("hold"), [onSend]),
    sendsOnce: true,
  });
  return {
    ...presses,
    accessibilityLabel: actions ? `${label}. ${sendActionText(actions.tap, t)}` : label,
    accessibilityHint: actions?.hold ? longPressHint(actions.hold, t) : undefined,
  };
}
