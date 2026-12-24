import type { AgentAttachment } from "@getpaseo/protocol/messages";
import { unwrapScriptMessage } from "@getpaseo/protocol/script-message";
import { unwrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import type { AgentQueueModel } from "@/agent-queue";
import type { UserComposerAttachment } from "@/attachments/types";
import { orderByInlineRefTokens } from "@/composer/attachments/inline-refs";
import type { SendBehavior } from "@/composer/input/state";
import { toStagedProviderSwitch, type StagedProviderSwitch } from "@/composer/provider-switch";

export interface RestoredQueuedMessage {
  /** The user's words; a dictated message comes back without its spoken-input tag. */
  text: string;
  /** The message came from the message box mic, so sending it again wraps it again. */
  spoken: boolean;
  attachments: UserComposerAttachment[];
  /** The switch the message was queued with, to stage again. */
  providerSwitch: StagedProviderSwitch | null;
}

interface WithdrawInput {
  model: Pick<AgentQueueModel, "withdraw">;
  messageId: string;
  /** The message left the queue before the host got the request. */
  alreadySending: () => void;
}

/** An image stays the upload the host holds: this device has no copy of it to edit. */
function restoredAttachment(attachment: AgentAttachment): UserComposerAttachment {
  return attachment.type === "uploaded_file" && attachment.role !== "image"
    ? { kind: "file", attachment }
    : { kind: "agent_attachment", attachment };
}

/**
 * Moves a queued message back into the composer. Only the host can say it is still queued. The
 * run results it carried go back to waiting on the chat, so their chips show again.
 */
export async function editQueuedMessage(
  input: WithdrawInput & { restore: (message: RestoredQueuedMessage) => void },
): Promise<void> {
  const result = await input.model.withdraw(input.messageId, { restoreRunResults: true });
  if (!result) return;
  if (!result.withdrawn) {
    input.alreadySending();
    return;
  }
  const spokenWords = unwrapSpokenInput(result.item.text);
  const text = spokenWords ?? unwrapScriptMessage(result.item.text) ?? result.item.text;
  input.restore({
    text,
    spoken: spokenWords !== null,
    attachments: orderByInlineRefTokens(
      text,
      (result.item.attachments ?? []).map(restoredAttachment),
    ),
    providerSwitch: result.item.providerSwitch
      ? toStagedProviderSwitch(result.item.providerSwitch)
      : null,
  });
}

export async function cancelQueuedMessage(input: WithdrawInput): Promise<void> {
  const result = await input.model.withdraw(input.messageId, { optimistic: true });
  if (result && !result.withdrawn) input.alreadySending();
}

export async function sendQueuedMessageNow(input: {
  model: Pick<AgentQueueModel, "promote">;
  messageId: string;
  sendBehavior: SendBehavior;
  /** Subscribes to newly delivered live queue IDs so scroll pins on the exact commit they land. */
  subscribeDelivered?: (onDelivered: () => void) => () => void;
  onMessageSent?: () => void;
}): Promise<void> {
  let notifiedSent = false;
  const notifySent = () => {
    if (notifiedSent) return;
    notifiedSent = true;
    input.onMessageSent?.();
  };
  const unsubscribe =
    input.onMessageSent && input.subscribeDelivered ? input.subscribeDelivered(notifySent) : null;
  try {
    const result = await input.model.promote(
      input.messageId,
      input.sendBehavior === "interrupt" ? "interrupt" : "steer",
    );
    if (!result?.promoted) return;
    // COMPAT(agentQueuePromoteDispatchedIds): added in v0.20.2, remove after 2027-06-01.
    // Hosts that return `dispatchedIds` report exact admission: empty means stopped/failed before
    // admission, so do not jump the scroll position; older hosts omit the field.
    if (result.dispatchedIds !== undefined && result.dispatchedIds.length === 0) return;
    notifySent();
  } finally {
    unsubscribe?.();
  }
}
