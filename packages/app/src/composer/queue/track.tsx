import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowRightLeft from "lucide-react-native/icons/arrow-right-left";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ArrowUpToLine from "lucide-react-native/icons/arrow-up-to-line";
import Bot from "lucide-react-native/icons/bot";
import GitPullRequest from "lucide-react-native/icons/git-pull-request";
import GripVertical from "lucide-react-native/icons/grip-vertical";
import Hourglass from "lucide-react-native/icons/hourglass";
import ListX from "lucide-react-native/icons/list-x";
import MoreVertical from "lucide-react-native/icons/ellipsis-vertical";
import Paperclip from "lucide-react-native/icons/paperclip";
import Pause from "lucide-react-native/icons/pause";
import Pencil from "lucide-react-native/icons/pencil";
import Play from "lucide-react-native/icons/play";
import X from "lucide-react-native/icons/x";
import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { useAgentQueue } from "@/agent-queue";
import { selectQueueWaitsForCompaction } from "@/agent-stream/compaction/model";
import { DraggableList, DraggableListHandle } from "@/components/draggable-list";
import type { DraggableRenderItemInfo } from "@/components/draggable-list.types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  extraMutedIconColorMapping,
  mutedIconColorMapping,
} from "@/components/ui/icon-button-chrome";
import type { MenuTriggerState } from "@/components/ui/menu";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ScrollView } from "@/components/ui/scroll-view";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import type { SendBehavior } from "@/composer/input/state";
import { COMPOSER_PADDING_HORIZONTAL } from "@/composer/input/toolbar-rails";
import { useKeyboardIsOver } from "@/keyboard/shift";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  cancelQueuedMessage,
  editQueuedMessage,
  sendQueuedMessageNow,
  type RestoredQueuedMessage,
} from "./actions";
import { useQueueTapGuard } from "./tap-guard";
import { foldedRowCount, presentQueue, type QueueRowView } from "./view";

const ThemedArrowDown = withUnistyles(ArrowDown);
const ThemedArrowRightLeft = withUnistyles(ArrowRightLeft);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedArrowUpToLine = withUnistyles(ArrowUpToLine);
const ThemedBot = withUnistyles(Bot);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedGripVertical = withUnistyles(GripVertical);
const ThemedHourglass = withUnistyles(Hourglass);
const ThemedListX = withUnistyles(ListX);
const ThemedMoreVertical = withUnistyles(MoreVertical);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedPause = withUnistyles(Pause);
const ThemedPencil = withUnistyles(Pencil);
const ThemedPlay = withUnistyles(Play);
const ThemedX = withUnistyles(X);
const moveToTopIcon = <ThemedArrowUpToLine size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const moveUpIcon = <ThemedArrowUp size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const moveDownIcon = <ThemedArrowDown size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const destructiveIconColorMapping = (theme: Theme) => ({ color: theme.colors.destructive });
const editIcon = <ThemedPencil size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const removeIcon = <ThemedX size={ICON_SIZE.sm} uniProps={destructiveIconColorMapping} />;

/** A few rows and the top of the next, so a longer queue reads as scrollable. */
const QUEUE_MAX_HEIGHT = 240;
/** Keep ~2 rows readable on phones without crowding the conversation or composer. */
const QUEUE_MAX_HEIGHT_COMPACT = 140;
const DRAG_GRIP_SIZE = 14;
const DRAG_HANDLE_SLOT = {
  position: "absolute",
  left: 0,
  width: COMPOSER_PADDING_HORIZONTAL,
  top: 0,
  bottom: 0,
  alignItems: "center",
  justifyContent: "center",
} as const;
/** Under this window height a phone's keyboard has taken the room, or the phone lies on its side. */
const CROWDED_WINDOW_HEIGHT = 560;

interface ComposerQueueTrackProps {
  serverId: string;
  agentId: string;
  /** The user's send behavior setting. Send now interrupts only when it is `interrupt`; otherwise it steers. */
  sendBehavior: SendBehavior;
  providerLabel: (provider: string) => string;
  onMessageSent?: () => void;
  onRestore: (message: RestoredQueuedMessage) => void;
  onAlreadySending: () => void;
  onError: (error: unknown) => void;
}

/** How much of the queue shows: all of it once opened, else what the room allows. */
function useQueueFold(rows: QueueRowView[], isCompact: boolean) {
  const isKeyboardOver = useKeyboardIsOver(0);
  const isShortWindow = useWindowDimensions().height < CROWDED_WINDOW_HEIGHT;
  const isCrowded = isCompact && (isKeyboardOver || isShortWindow);
  // Opening the keyboard folds a queue he had expanded before it.
  const [expandedIn, setExpandedIn] = useState<"crowded" | "roomy" | null>(null);
  const room = isCrowded ? "crowded" : "roomy";
  const isExpanded = expandedIn === room;
  const foldedCount = foldedRowCount(rows.length, isCrowded);
  // The shown rows are a prefix, so their indexes are queue indexes.
  const shownRows = useMemo(
    () => (isExpanded ? rows : rows.slice(0, foldedCount)),
    [foldedCount, isExpanded, rows],
  );
  const toggleExpanded = useCallback(
    () => setExpandedIn((current) => (current === room ? null : room)),
    [room],
  );
  return { isCrowded, isExpanded, foldedCount, shownRows, toggleExpanded };
}

/** The messages the host holds for this agent, in the order it will send them. */
export function ComposerQueueTrack({
  serverId,
  agentId,
  sendBehavior,
  providerLabel,
  onMessageSent,
  onRestore,
  onAlreadySending,
  onError,
}: ComposerQueueTrackProps): ReactElement | null {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const iconSize = paneContentToolbarIconSize(isCompact);
  const { model, queue } = useAgentQueue(serverId, agentId);
  // COMPAT(agentQueueControls): added in fork v0.18.x, remove gate after 2027-12-04.
  // Until the host says, rows from the last visit stand as they did then.
  const canControl = useHostFeatureAvailability(serverId, "agentQueueControls") !== false;
  const titles = useSessionStore(useShallow(selectSenderTitles(queue.items, serverId)));
  const deliveredIds = useSessionStore((state) =>
    queue.items.length > 0
      ? state.sessions[serverId]?.observedDeliveredQueueIds.get(agentId)
      : undefined,
  );
  const waitsForCompaction = useSessionStore((state) =>
    selectQueueWaitsForCompaction(state.sessions[serverId], agentId, sendBehavior === "queue"),
  );
  const view = useMemo(
    () =>
      presentQueue(queue, {
        t,
        agentTitle: (senderId) => titles[senderId] ?? null,
        providerLabel,
        deliveredIds,
        waitsForCompaction,
      }),
    [deliveredIds, providerLabel, queue, t, titles, waitsForCompaction],
  );

  const rowCount = view.rows.length;
  const { isCrowded, isExpanded, foldedCount, shownRows, toggleExpanded } = useQueueFold(
    view.rows,
    isCompact,
  );
  const shownCount = shownRows.length;
  const allowsPress = useQueueTapGuard(view.rows);

  const handleEdit = useCallback(
    (messageId: string) => {
      if (!allowsPress()) return;
      editQueuedMessage({
        model,
        messageId,
        restore: onRestore,
        alreadySending: onAlreadySending,
      }).catch(onError);
    },
    [allowsPress, model, onRestore, onAlreadySending, onError],
  );
  const handleCancel = useCallback(
    (messageId: string) => {
      if (!allowsPress()) return;
      cancelQueuedMessage({ model, messageId, alreadySending: onAlreadySending }).catch(onError);
    },
    [allowsPress, model, onAlreadySending, onError],
  );
  const handleSendNow = useCallback(
    (messageId: string) => {
      if (!allowsPress()) return;
      const subscribeDelivered = (onDelivered: () => void) => {
        const before = useSessionStore
          .getState()
          .sessions[serverId]?.observedDeliveredQueueIds.get(agentId);
        return useSessionStore.subscribe((state) => {
          const current = state.sessions[serverId]?.observedDeliveredQueueIds.get(agentId);
          if (current && current !== before) {
            onDelivered();
          }
        });
      };
      sendQueuedMessageNow({
        model,
        messageId,
        sendBehavior,
        subscribeDelivered,
        onMessageSent,
      }).catch(onError);
    },
    [agentId, allowsPress, model, onError, onMessageSent, sendBehavior, serverId],
  );
  const handleMove = useCallback(
    (messageId: string, toIndex: number) => {
      model.move(messageId, toIndex).catch(onError);
    },
    [model, onError],
  );
  const handleDragEnd = useCallback(
    (rows: QueueRowView[], movedId: string) => {
      const toIndex = rows.findIndex((row) => row.id === movedId);
      if (toIndex !== -1) handleMove(movedId, toIndex);
    },
    [handleMove],
  );
  const handleTogglePaused = useCallback(() => {
    if (!allowsPress()) return;
    model.setPaused(!queue.held).catch(onError);
  }, [allowsPress, model, onError, queue.held]);
  const handleClear = useCallback(() => {
    if (!allowsPress()) return;
    void (async () => {
      const confirmed = await confirmDialog({
        title: t("composer.queue.clearTitle"),
        message: t("composer.queue.clearMessage"),
        confirmLabel: t("composer.queue.clearConfirm"),
        destructive: true,
      });
      if (confirmed) await model.clear();
    })().catch(onError);
  }, [allowsPress, model, onError, t]);
  const handleToggleExpanded = useCallback(() => {
    if (allowsPress()) toggleExpanded();
  }, [allowsPress, toggleExpanded]);
  const renderDraggableRow = useCallback(
    ({ item, index, isActive }: DraggableRenderItemInfo<QueueRowView>) => (
      // Cells stay contiguous (the gap lives inside them) so native drag offsets match the
      // measured cell heights.
      <View style={index < shownCount - 1 ? styles.cellGap : undefined}>
        <QueueRow
          row={item}
          index={index}
          count={rowCount}
          dragging={isActive}
          onEdit={handleEdit}
          onCancel={handleCancel}
          onSendNow={handleSendNow}
          onMove={handleMove}
        />
      </View>
    ),
    [handleCancel, handleEdit, handleMove, handleSendNow, rowCount, shownCount],
  );

  const failedToLoad = queue.status === "error";
  if (rowCount === 0 && !failedToLoad) return null;
  const showsHeader = canControl && rowCount > 0;
  const hiddenCount = rowCount - foldedCount;
  // The header beside it already says how many there are, and a narrow phone has no room for both.
  const expandLabel =
    foldedCount === 0
      ? t("composer.queue.show")
      : t("composer.queue.showMore", { count: hiddenCount });
  const expandToggle =
    hiddenCount > 0 ? (
      <Button
        variant="ghost"
        size="sm"
        onPress={handleToggleExpanded}
        testID="composer-queue-collapse-toggle"
      >
        {isExpanded ? t("composer.queue.showLess") : expandLabel}
      </Button>
    ) : null;
  // Folded to its header, the queue is one line, so the toggle sits in it.
  const togglesInHeader = showsHeader && isCrowded;

  return (
    <View style={styles.track}>
      {failedToLoad ? (
        <View style={styles.status}>
          <Text style={styles.muted}>{t("composer.queue.loadFailed")}</Text>
          <Button variant="ghost" size="sm" onPress={model.retry}>
            {t("composer.queue.retry")}
          </Button>
        </View>
      ) : null}
      {showsHeader ? (
        <View style={styles.status}>
          <Text style={[styles.muted, styles.header]} numberOfLines={1}>
            {t("composer.queue.header", { count: rowCount })}
          </Text>
          {togglesInHeader ? expandToggle : null}
          <ToolbarButton
            label={queue.held ? t("composer.queue.resume") : t("composer.queue.pause")}
            tooltipSide="top"
            compact={isCompact}
            onPress={handleTogglePaused}
            testID="composer-queue-pause-toggle"
          >
            {queue.held ? (
              <ThemedPlay size={iconSize} uniProps={mutedIconColorMapping} />
            ) : (
              <ThemedPause size={iconSize} uniProps={mutedIconColorMapping} />
            )}
          </ToolbarButton>
          <ToolbarButton
            label={t("composer.queue.clear")}
            tooltipSide="top"
            compact={isCompact}
            onPress={handleClear}
            testID="composer-queue-clear"
          >
            <ThemedListX size={iconSize} uniProps={mutedIconColorMapping} />
          </ToolbarButton>
        </View>
      ) : null}
      {view.notice ? (
        <View style={styles.status}>
          <LineIcon>
            {queue.held ? (
              <ThemedPause size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
            ) : (
              <ThemedHourglass size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
            )}
          </LineIcon>
          <Text style={styles.muted}>{view.notice}</Text>
        </View>
      ) : null}
      {/* The frame sizes the list: a style on this ScrollView is dropped on web. */}
      <View
        style={[
          styles.rowsFrame,
          isCompact && styles.rowsFrameCompact,
          shownCount === 0 && styles.rowsFrameFolded,
        ]}
      >
        <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          {canControl ? (
            <View role="list" aria-label={t("composer.queue.title")}>
              <DraggableList
                data={shownRows}
                keyExtractor={rowKey}
                renderItem={renderDraggableRow}
                onDragEnd={handleDragEnd}
                extraData={shownCount}
                scrollEnabled={false}
                useDragHandle
                testID="composer-queue-list"
              />
            </View>
          ) : (
            <View style={styles.rows} role="list" aria-label={t("composer.queue.title")}>
              {shownRows.map((row) => (
                <QueueRow
                  key={row.id}
                  row={row}
                  index={null}
                  count={rowCount}
                  dragging={false}
                  onEdit={handleEdit}
                  onCancel={handleCancel}
                  onSendNow={handleSendNow}
                  onMove={handleMove}
                />
              ))}
            </View>
          )}
        </ScrollView>
      </View>
      {expandToggle && !togglesInHeader ? <View style={styles.status}>{expandToggle}</View> : null}
    </View>
  );
}

function rowKey(row: QueueRowView): string {
  return row.id;
}

/** An icon beside text that truncates keeps its size; the text gives up the width. */
function LineIcon({ children }: { children: ReactNode }): ReactElement {
  return <View style={styles.lineIcon}>{children}</View>;
}

function selectSenderTitles(items: readonly PaseoAgentQueueItem[], hostId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>): Record<string, string> => {
    const titles: Record<string, string> = {};
    for (const { sender } of items) {
      if (sender.kind !== "agent_message" && sender.kind !== "agent_notification") continue;
      const session = state.sessions[sender.serverId ?? hostId];
      const relayedBy = sender.kind === "agent_message" ? sender.ownerRelay?.agentId : undefined;
      const agentId = relayedBy ?? sender.agentId;
      const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
      if (agent?.title) titles[agentId] = agent.title;
    }
    return titles;
  };
}

function QueueRowContent({ row }: { row: QueueRowView }): ReactElement {
  return (
    <>
      {row.label ? (
        <View style={styles.meta}>
          <LineIcon>
            {row.icon === "change_request" ? (
              <ThemedGitPullRequest size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
            ) : (
              <ThemedBot size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
            )}
          </LineIcon>
          <Text style={styles.metaText} numberOfLines={1}>
            {row.label}
          </Text>
        </View>
      ) : null}
      {row.preview ? (
        <Text style={styles.preview} numberOfLines={2} ellipsizeMode="tail">
          {row.preview}
        </Text>
      ) : null}
      {row.attachmentLabel ? (
        <View style={styles.meta}>
          <LineIcon>
            <ThemedPaperclip size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
          </LineIcon>
          <Text style={styles.metaText}>{row.attachmentLabel}</Text>
        </View>
      ) : null}
      {row.switchLabel ? (
        <View style={styles.meta}>
          <LineIcon>
            <ThemedArrowRightLeft size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
          </LineIcon>
          <Text style={styles.metaText} numberOfLines={1}>
            {row.switchLabel}
          </Text>
        </View>
      ) : null}
    </>
  );
}

/**
 * One queued message inside its hover target. The drag grip shows while the pointer is over the
 * row, keyboard focus is inside it, or the row is dragged, and always where there is no hover.
 */
function QueueRow({
  row,
  index,
  count,
  dragging,
  onEdit,
  onCancel,
  onSendNow,
  onMove,
}: {
  row: QueueRowView;
  /** Where the row sits in a queue the host can reorder. Null when it cannot. */
  index: number | null;
  count: number;
  dragging: boolean;
  onEdit: (messageId: string) => void;
  onCancel: (messageId: string) => void;
  onSendNow: (messageId: string) => void;
  onMove: (messageId: string, toIndex: number) => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const iconSize = paneContentToolbarIconSize(isCompact);
  const handleEdit = useCallback(() => onEdit(row.id), [onEdit, row.id]);
  const handleCancel = useCallback(() => onCancel(row.id), [onCancel, row.id]);
  const handleSendNow = useCallback(() => onSendNow(row.id), [onSendNow, row.id]);
  const [isHovered, setIsHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setIsHovered(true), []);
  const handlePointerLeave = useCallback(() => setIsHovered(false), []);
  // Focus events bubble from the row's controls, so tabbing onto the grip reveals it.
  const [hasFocus, setHasFocus] = useState(false);
  const handleFocus = useCallback(() => setHasFocus(true), []);
  const handleBlur = useCallback(() => setHasFocus(false), []);
  const canMove = index !== null && count > 1;
  const gripVisible = isHovered || hasFocus || dragging || isNative || isCompact;

  return (
    <View
      style={styles.hoverTarget}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <View style={styles.row} role="listitem">
        {index !== null ? (
          <DraggableListHandle
            accessibilityLabel={t("composer.queue.reorder")}
            style={gripVisible ? styles.dragHandle : styles.dragHandleHidden}
            testID={`composer-queue-drag-${row.id}`}
          >
            <ThemedGripVertical size={DRAG_GRIP_SIZE} uniProps={extraMutedIconColorMapping} />
          </DraggableListHandle>
        ) : null}
        {isCompact && row.canEdit ? (
          <PressHighlight
            style={styles.body}
            highlightStyle={styles.bodyPressed}
            accessibilityRole="button"
            accessibilityHint={t("composer.queue.edit")}
            disabled={row.disabled}
            onPress={handleEdit}
            testID={`composer-queue-edit-${row.id}`}
          >
            <QueueRowContent row={row} />
          </PressHighlight>
        ) : (
          <View style={styles.body}>
            <QueueRowContent row={row} />
          </View>
        )}
        <View style={styles.actions}>
          {isCompact || canMove ? (
            <QueueRowMenu
              row={row}
              index={canMove ? index : null}
              count={count}
              iconSize={iconSize}
              onMove={onMove}
              onEdit={isCompact && row.canEdit ? handleEdit : undefined}
              onRemove={isCompact ? handleCancel : undefined}
            />
          ) : null}
          {!isCompact && row.canEdit ? (
            <ToolbarButton
              label={t("composer.queue.edit")}
              tooltipSide="top"
              disabled={row.disabled}
              onPress={handleEdit}
            >
              <ThemedPencil size={iconSize} uniProps={mutedIconColorMapping} />
            </ToolbarButton>
          ) : null}
          <ToolbarButton
            label={t("composer.queue.sendNow")}
            tooltipSide="top"
            compact={isCompact}
            disabled={row.disabled}
            onPress={handleSendNow}
          >
            <ThemedArrowUp size={iconSize} uniProps={mutedIconColorMapping} />
          </ToolbarButton>
          {isCompact ? null : (
            <ToolbarButton
              label={t("composer.queue.cancel")}
              tooltipSide="top"
              disabled={row.disabled}
              onPress={handleCancel}
            >
              <ThemedX size={iconSize} uniProps={mutedIconColorMapping} />
            </ToolbarButton>
          )}
        </View>
      </View>
    </View>
  );
}

/**
 * The row's quieter actions: reordering without a drag, and on a phone also Edit and Remove. Four
 * buttons in the row left its text half of a phone's width, with Remove beside Send now.
 */
function QueueRowMenu({
  row,
  index,
  count,
  iconSize,
  onMove,
  onEdit,
  onRemove,
}: {
  row: QueueRowView;
  /** Null when the message has nowhere to move. */
  index: number | null;
  count: number;
  iconSize: number;
  onMove: (messageId: string, toIndex: number) => void;
  onEdit?: () => void;
  onRemove?: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const label = t("composer.queue.actions");
  return (
    <DropdownMenu compactMode="sheet">
      <DropdownMenuTrigger
        hitSlop={4}
        style={menuTriggerStyle}
        disabled={row.disabled}
        accessibilityRole={isWeb ? undefined : "button"}
        accessibilityLabel={label}
        testID={`composer-queue-menu-${row.id}`}
      >
        <ThemedMoreVertical size={iconSize} uniProps={mutedIconColorMapping} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width={200} sheetTitle={label}>
        {onEdit ? (
          <DropdownMenuItem leading={editIcon} onSelect={onEdit}>
            {t("composer.queue.edit")}
          </DropdownMenuItem>
        ) : null}
        {index === null ? null : (
          <MoveItems messageId={row.id} index={index} count={count} onMove={onMove} />
        )}
        {onRemove ? (
          <DropdownMenuItem leading={removeIcon} destructive onSelect={onRemove}>
            {t("composer.queue.cancel")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MoveItems({
  messageId,
  index,
  count,
  onMove,
}: {
  messageId: string;
  index: number;
  count: number;
  onMove: (messageId: string, toIndex: number) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handleMoveToTop = useCallback(() => onMove(messageId, 0), [messageId, onMove]);
  const handleMoveUp = useCallback(() => onMove(messageId, index - 1), [index, messageId, onMove]);
  const handleMoveDown = useCallback(
    () => onMove(messageId, index + 1),
    [index, messageId, onMove],
  );
  return (
    <>
      <DropdownMenuItem leading={moveToTopIcon} disabled={index === 0} onSelect={handleMoveToTop}>
        {t("composer.queue.moveToTop")}
      </DropdownMenuItem>
      <DropdownMenuItem leading={moveUpIcon} disabled={index === 0} onSelect={handleMoveUp}>
        {t("composer.queue.moveUp")}
      </DropdownMenuItem>
      <DropdownMenuItem
        leading={moveDownIcon}
        disabled={index === count - 1}
        onSelect={handleMoveDown}
      >
        {t("composer.queue.moveDown")}
      </DropdownMenuItem>
    </>
  );
}

function menuTriggerStyle({ hovered, pressed, open }: MenuTriggerState) {
  return [styles.menuTrigger, (hovered || pressed || open) && styles.menuTriggerActive];
}

const styles = StyleSheet.create((theme) => ({
  // The composer's height is capped. When it runs out, the queue gives up height and its rows
  // scroll before the message input shrinks.
  track: {
    flexShrink: 1000,
    minHeight: 0,
    gap: theme.spacing[2],
  },
  // Rows put their text on the composer's text rail: the same border, then the same padding.
  // The status line carries a clear border to land there too.
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: COMPOSER_PADDING_HORIZONTAL,
    borderLeftWidth: theme.borderWidth[1],
    borderColor: "transparent",
  },
  header: {
    flex: 1,
    minWidth: 0,
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  rowsFrame: {
    flexShrink: 1,
    minHeight: 0,
    maxHeight: QUEUE_MAX_HEIGHT,
  },
  rowsFrameCompact: {
    maxHeight: QUEUE_MAX_HEIGHT_COMPACT,
  },
  // The list stays mounted, so the rows come back at once; it takes no gap of the track.
  rowsFrameFolded: {
    display: "none",
  },
  rows: {
    gap: theme.spacing[2],
  },
  cellGap: {
    paddingBottom: theme.spacing[2],
  },
  hoverTarget: {
    position: "relative",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingLeft: COMPOSER_PADDING_HORIZONTAL,
    paddingRight: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  // The grip hangs in the row's leading padding, so the text keeps the composer's rail and
  // revealing it on hover moves nothing.
  dragHandle: DRAG_HANDLE_SLOT,
  dragHandleHidden: { ...DRAG_HANDLE_SLOT, opacity: 0 },
  body: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  bodyPressed: {
    opacity: 0.6,
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  lineIcon: {
    flexShrink: 0,
  },
  metaText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  preview: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  menuTrigger: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  menuTriggerActive: {
    backgroundColor: theme.colors.surface2,
  },
}));
