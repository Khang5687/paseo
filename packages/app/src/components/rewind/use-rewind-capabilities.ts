import type { TFunction } from "i18next";
import type { AgentCapabilityFlags } from "@getpaseo/protocol/agent-types";

export type RewindMode = "conversation" | "files" | "both";

export interface RewindMenuItem {
  mode: RewindMode;
  label: string;
  testID: string;
}

export interface RewindMenuLabels {
  conversation: string;
  files: string;
  both: string;
}

const DEFAULT_REWIND_MENU_LABELS: RewindMenuLabels = {
  conversation: "Rewind conversation",
  files: "Rewind files",
  both: "Rewind conversation and files",
};

export function isRewindableMessage(messageId: string | undefined, hasContent: boolean): boolean {
  return Boolean(messageId) && hasContent;
}

export function hasRewindCapabilities(
  capabilities:
    | Pick<
        AgentCapabilityFlags,
        "supportsRewindConversation" | "supportsRewindFiles" | "supportsRewindBoth"
      >
    | null
    | undefined,
): boolean {
  return Boolean(
    capabilities &&
    (capabilities.supportsRewindConversation ||
      capabilities.supportsRewindFiles ||
      capabilities.supportsRewindBoth),
  );
}

/**
 * Whether a user prompt belongs to the active provider segment (after the latest provider switch).
 * Prompts from earlier provider segments cannot be rewound.
 */
export function isPromptInActiveSegment(
  timelineCursor: { anchorSeq?: number; seq?: number } | undefined,
  activeSegmentStartSeq: number | undefined,
): boolean {
  if (!activeSegmentStartSeq || activeSegmentStartSeq <= 0) return true;
  const anchor = timelineCursor?.anchorSeq ?? timelineCursor?.seq;
  if (anchor === undefined) return true;
  return anchor > activeSegmentStartSeq;
}

export function resolveRewindMenuItems(
  capabilities:
    | Pick<
        AgentCapabilityFlags,
        "supportsRewindConversation" | "supportsRewindFiles" | "supportsRewindBoth"
      >
    | null
    | undefined,
  labelsInput?: Partial<RewindMenuLabels>,
): RewindMenuItem[] {
  if (!capabilities) {
    return [];
  }
  const labels = { ...DEFAULT_REWIND_MENU_LABELS, ...labelsInput };
  const items: RewindMenuItem[] = [];
  if (capabilities.supportsRewindConversation) {
    items.push({
      mode: "conversation",
      label: labels.conversation,
      testID: "rewind-menu-conversation",
    });
  }
  if (capabilities.supportsRewindFiles) {
    items.push({
      mode: "files",
      label: labels.files,
      testID: "rewind-menu-files",
    });
  }
  if (capabilities.supportsRewindBoth) {
    items.push({
      mode: "both",
      label: labels.both,
      testID: "rewind-menu-both",
    });
  }
  return items;
}

/** The menu under a message: each row says what it takes away or puts back. */
export function getRewindMenuItems(
  capabilities: Parameters<typeof resolveRewindMenuItems>[0],
  t: TFunction,
): RewindMenuItem[] {
  return resolveRewindMenuItems(capabilities, {
    conversation: t("consequences.rewind.conversation"),
    files: t("consequences.rewind.files"),
    both: t("consequences.rewind.both"),
  });
}

export interface RewindCommandItem extends RewindMenuItem {
  description: string;
}

/** The Command Center rows. They act on the last message, so they cannot say "from here on". */
export function getRewindCommandItems(
  capabilities: Parameters<typeof resolveRewindMenuItems>[0],
  t: TFunction,
): RewindCommandItem[] {
  const descriptions: Record<RewindMode, string> = {
    conversation: t("consequences.rewind.lastConversation"),
    files: t("consequences.rewind.lastFiles"),
    both: t("consequences.rewind.lastBoth"),
  };
  return resolveRewindMenuItems(capabilities, {
    conversation: t("rewind.actions.conversation"),
    files: t("rewind.actions.files"),
    both: t("rewind.actions.both"),
  }).map(({ mode, label, testID }) => ({ mode, label, testID, description: descriptions[mode] }));
}
