import { useCallback, useMemo, type ReactElement } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import History from "lucide-react-native/icons/rotate-ccw-clock";
import type { AgentDraftSnapshotSummary } from "@getpaseo/protocol/messages";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { foregroundIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import type { MenuTriggerState } from "@/components/ui/menu";
import { useTouchSlop, type TouchSlop } from "@/components/ui/touch-slop";
import { useIsCompactFormFactor } from "@/constants/layout";
import { formatTimeAgo } from "@/utils/time";
import { pillStyles } from "@/components/ui/pill";
import { useComposerPillLook } from "../pill-styles";
import { COMPOSER_STATUS_LINE_SLOP } from "../status-line";

export interface DraftHistoryControlProps {
  history: AgentDraftSnapshotSummary[];
  onRestore: (snapshotId: string) => void;
  disabled?: boolean;
  /** May stand over the chat's margin, right under the buttons of the last message. */
  isOverChat?: boolean;
}

/** Takes the phone's icon-only pill (30 by 28) to a 44 pt target. */
const ICON_ONLY_SLOP: TouchSlop = { ...COMPOSER_STATUS_LINE_SLOP, left: 7, right: 7 };
/** Over the chat the room above it belongs to the last message's buttons. */
const OVER_CHAT_SLOP: TouchSlop = { ...ICON_ONLY_SLOP, top: 0 };

const ThemedHistory = withUnistyles(History);

export function DraftHistoryControl({
  history,
  onRestore,
  disabled = false,
  isOverChat = false,
}: DraftHistoryControlProps): ReactElement | null {
  const { t } = useTranslation();
  const entries = useMemo(() => [...history].sort((a, b) => b.createdAt - a.createdAt), [history]);
  const { body: pillBody, isOnPicture } = useComposerPillLook();
  // On the phone the line belongs to what the chat waits on, so the word goes and the icon stays.
  const isCompact = useIsCompactFormFactor();
  const compactSlop = isOverChat ? OVER_CHAT_SLOP : ICON_ONLY_SLOP;
  const touchSlop = useTouchSlop(isCompact ? compactSlop : null);
  const triggerStyle = useCallback(
    ({ hovered, pressed, open }: MenuTriggerState) => [
      pillBody,
      styles.trigger,
      (hovered || pressed || open) && pillStyles.bodyActive,
    ],
    [pillBody],
  );

  if (entries.length === 0) return null;

  const label = t("composer.draftHistory.restore");
  return (
    <DropdownMenu compactMode="sheet">
      <DropdownMenuTrigger
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        testID="draft-history-trigger"
        style={triggerStyle}
        hitSlop={touchSlop.hitSlop}
      >
        {touchSlop.area}
        <ThemedHistory
          size={14}
          uniProps={isOnPicture ? foregroundIconColorMapping : mutedIconColorMapping}
        />
        {isCompact ? null : (
          <Text style={pillStyles.label} numberOfLines={1}>
            {label}
          </Text>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        offset={8}
        minWidth={260}
        maxWidth={360}
        testID="draft-history-menu"
        sheetTitle={label}
      >
        {entries.map((entry, index) => (
          <DraftHistoryItem key={entry.id} entry={entry} index={index} onRestore={onRestore} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DraftHistoryItem({
  entry,
  index,
  onRestore,
}: {
  entry: AgentDraftSnapshotSummary;
  index: number;
  onRestore: (snapshotId: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handleSelect = useCallback(() => onRestore(entry.id), [entry.id, onRestore]);
  const preview = entry.preview.trim() || t("composer.draftHistory.attachmentsOnly");
  const timeAgo = formatTimeAgo(new Date(entry.createdAt));
  const description =
    entry.attachmentCount > 0
      ? `${timeAgo} · ${t("composer.draftHistory.attachments", { count: entry.attachmentCount })}`
      : timeAgo;
  return (
    <DropdownMenuItem
      testID={`draft-history-item-${index}`}
      description={description}
      onSelect={handleSelect}
    >
      {preview}
    </DropdownMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: {
    alignSelf: "flex-start",
    gap: theme.spacing[1],
  },
}));
