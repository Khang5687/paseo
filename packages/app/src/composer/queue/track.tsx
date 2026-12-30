import {
  createContext,
  memo,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowRightLeft from "lucide-react-native/icons/arrow-right-left";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ArrowUpToLine from "lucide-react-native/icons/arrow-up-to-line";
import Bot from "lucide-react-native/icons/bot";
import GitPullRequest from "lucide-react-native/icons/git-pull-request";
import GripVertical from "lucide-react-native/icons/grip-vertical";
import Hourglass from "lucide-react-native/icons/hourglass";
import MoreVertical from "lucide-react-native/icons/ellipsis-vertical";
import Paperclip from "lucide-react-native/icons/paperclip";
import Pause from "lucide-react-native/icons/pause";
import Pencil from "lucide-react-native/icons/pencil";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import type { AgentQueueModel } from "@/agent-queue";
import { Button } from "@/components/ui/button";
import {
  extraMutedIconColorMapping,
  mutedIconColorMapping,
} from "@/components/ui/icon-button-chrome";
import {
  MenuItem,
  useMenuContext,
  useMenuSubTrigger,
  type MenuPageDefinition,
} from "@/components/ui/menu";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { DragHandle, SortableList, type SortableListRenderItemInfo } from "@/dnd";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import type { SendBehavior } from "@/composer/input/state";
import { ComposerTrackScroll } from "@/composer/track-scroll";
import { useSessionStore } from "@/stores/session-store";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { cancelQueuedMessage, editQueuedMessage, sendQueuedMessageNow } from "./actions";
import type { QueueMessageBox } from "./message-box";
import { hostIndexFor, type QueueRowView, type QueueView } from "./view";

const ThemedArrowDown = withUnistyles(ArrowDown);
const ThemedArrowRightLeft = withUnistyles(ArrowRightLeft);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedArrowUpToLine = withUnistyles(ArrowUpToLine);
const ThemedBot = withUnistyles(Bot);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedGripVertical = withUnistyles(GripVertical);
const ThemedHourglass = withUnistyles(Hourglass);
const ThemedMoreVertical = withUnistyles(MoreVertical);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedPause = withUnistyles(Pause);
const ThemedSquareTerminal = withUnistyles(SquareTerminal);
const ThemedTriangleAlert = withUnistyles(TriangleAlert);
const dangerIconColorMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });
const ThemedPencil = withUnistyles(Pencil);
const ThemedX = withUnistyles(X);
const moveToTopIcon = <ThemedArrowUpToLine size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const moveUpIcon = <ThemedArrowUp size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const moveDownIcon = <ThemedArrowDown size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const destructiveIconColorMapping = (theme: Theme) => ({ color: theme.colors.destructive });
const editIcon = <ThemedPencil size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;
const removeIcon = <ThemedX size={ICON_SIZE.sm} uniProps={destructiveIconColorMapping} />;

/** False for the copy that follows the pointer in a drag: it is drawn outside the list's menu. */
const InQueueListContext = createContext(false);

const DRAG_GRIP_SIZE = 14;
/** In the list, and on its own page, where two notes that begin alike can be told apart. */
const ROW_MESSAGE_LINES = 2;
const PAGE_MESSAGE_LINES = 8;

interface QueueTarget {
  /** A prop, not the context: a phone's sheet is drawn at the root of the app, outside of it. */
  box: RefObject<QueueMessageBox | null>;
  serverId: string;
  agentId: string;
  model: AgentQueueModel;
  /** The user's send behavior setting. Send now interrupts only when it is `interrupt`; otherwise it steers. */
  sendBehavior: SendBehavior;
}

interface QueueRowActions {
  onEdit: (messageId: string) => void;
  onCancel: (messageId: string) => void;
  onSendNow: (messageId: string) => void;
  /** Puts one of his messages at `toIndex` among his own. */
  onMove: (messageId: string, toIndex: number) => void;
}

function useQueueRowActions(
  { box, serverId, agentId, model, sendBehavior }: QueueTarget,
  rows: readonly QueueRowView[],
): QueueRowActions {
  const onEdit = useCallback(
    (messageId: string) => {
      // The words leave the host's queue, so there has to be a box that takes them.
      const messageBox = box.current;
      if (!messageBox) return;
      editQueuedMessage({
        model,
        messageId,
        restore: messageBox.onRestore,
        alreadySending: messageBox.onAlreadySending,
      }).catch(messageBox.onError);
    },
    [box, model],
  );
  const onCancel = useCallback(
    (messageId: string) => {
      const messageBox = box.current;
      if (!messageBox) return;
      cancelQueuedMessage({ model, messageId, alreadySending: messageBox.onAlreadySending }).catch(
        messageBox.onError,
      );
    },
    [box, model],
  );
  const onSendNow = useCallback(
    (messageId: string) => {
      const messageBox = box.current;
      if (!messageBox) return;
      const subscribeDelivered = (onDelivered: () => void) => {
        const before = useSessionStore
          .getState()
          .sessions[serverId]?.observedDeliveredQueueIds.get(agentId);
        return useSessionStore.subscribe((state) => {
          const delivered = state.sessions[serverId]?.observedDeliveredQueueIds.get(agentId);
          if (delivered && delivered !== before) {
            onDelivered();
          }
        });
      };
      sendQueuedMessageNow({
        model,
        messageId,
        sendBehavior,
        subscribeDelivered,
        onMessageSent: messageBox.onMessageSent,
      }).catch(messageBox.onError);
    },
    [agentId, box, model, sendBehavior, serverId],
  );
  const onMove = useCallback(
    (messageId: string, toIndex: number) => {
      model.move(messageId, hostIndexFor(rows, messageId, toIndex)).catch(box.current?.onError);
    },
    [box, model, rows],
  );
  return useMemo(
    () => ({ onEdit, onCancel, onSendNow, onMove }),
    [onCancel, onEdit, onMove, onSendNow],
  );
}

/**
 * What stands in the queue's panel: his messages in the order the host will send them, and under
 * them what others queued for the agent.
 */
export function ComposerQueueTrack({
  view,
  held,
  wasRefused,
  hasFailed,
  canMove,
  allowsPress,
  ...target
}: QueueTarget & {
  view: QueueView;
  held: boolean;
  /** A failed start holds the queue, and the notice says why. */
  wasRefused: boolean;
  hasFailed: boolean;
  canMove: boolean;
  /**
   * False for the moment after a row left, when the next one has slid under his finger. Only the
   * buttons in the rows ask: a row's page names its one message and does not slide.
   */
  allowsPress: () => boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { selectItem } = useMenuContext("ComposerQueueTrack");
  const { model } = target;
  const { rows, notes, notice } = view;
  let noticeIcon = <ThemedHourglass size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />;
  if (wasRefused) {
    noticeIcon = <ThemedTriangleAlert size={ICON_SIZE.xs} uniProps={dangerIconColorMapping} />;
  } else if (held) {
    noticeIcon = <ThemedPause size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />;
  }
  const actions = useQueueRowActions(target, rows);
  const { onEdit, onCancel, onSendNow, onMove } = actions;
  const handleCancel = useCallback(
    (messageId: string) => {
      if (allowsPress()) onCancel(messageId);
    },
    [allowsPress, onCancel],
  );
  const handleSendNow = useCallback(
    (messageId: string) => {
      if (allowsPress()) onSendNow(messageId);
    },
    [allowsPress, onSendNow],
  );
  // The words go to the message box, so the panel makes room for it first.
  const handleEdit = useCallback(
    (messageId: string) => {
      if (allowsPress()) selectItem(() => onEdit(messageId), true);
    },
    [allowsPress, onEdit, selectItem],
  );
  const handleReorder = useCallback(
    (moved: QueueRowView[], movedId: string) => {
      const place = moved.findIndex((row) => row.id === movedId);
      if (place === -1) return;
      // A message may have gone out during the drag, so its place is before the row he put it at,
      // in the list of now.
      const following = new Set(moved.slice(place + 1).map((row) => row.id));
      const others = rows.filter((row) => row.id !== movedId);
      const next = others.findIndex((row) => following.has(row.id));
      onMove(movedId, next === -1 ? others.length : next);
    },
    [onMove, rows],
  );
  const renderDraggableRow = useCallback(
    ({ item, isDragging }: SortableListRenderItemInfo<QueueRowView>) => (
      <QueueRow
        row={item}
        canMove
        hasGripRail
        dragging={isDragging}
        onEdit={handleEdit}
        onCancel={handleCancel}
        onSendNow={handleSendNow}
      />
    ),
    [handleCancel, handleEdit, handleSendNow],
  );
  const plainRow = (row: QueueRowView) => (
    <QueueRow
      key={row.id}
      row={row}
      canMove={false}
      hasGripRail={canMove}
      dragging={false}
      onEdit={handleEdit}
      onCancel={handleCancel}
      onSendNow={handleSendNow}
    />
  );

  return (
    <ComposerTrackScroll contentStyle={styles.track} testID="composer-queue-panel">
      {hasFailed ? (
        <View style={styles.status}>
          <Text style={styles.muted}>{t("composer.queue.loadFailed")}</Text>
          <Button variant="ghost" size="sm" onPress={model.retry}>
            {t("composer.queue.retry")}
          </Button>
        </View>
      ) : null}
      {notice ? (
        <View style={styles.status}>
          <LineIcon>{noticeIcon}</LineIcon>
          <Text style={styles.muted}>{notice}</Text>
        </View>
      ) : null}
      {rows.length > 0 ? (
        <InQueueListContext value>
          <View role="list" aria-label={t("composer.queue.title")}>
            {canMove ? (
              <SortableList
                data={rows}
                keyExtractor={rowKey}
                renderItem={renderDraggableRow}
                onReorder={handleReorder}
                handleOnly
                keepsMoveOnDataChange
                testID="composer-queue-list"
              />
            ) : (
              <View testID="composer-queue-list">{rows.map(plainRow)}</View>
            )}
          </View>
        </InQueueListContext>
      ) : null}
      {notes.length > 0 ? (
        <InQueueListContext value>
          <View role="list" aria-label={t("composer.queue.notes")} testID="composer-queue-notes">
            {rows.length > 0 ? (
              <View style={styles.status}>
                <Text style={styles.muted}>
                  {t("composer.queue.notesHeader", { count: notes.length })}
                </Text>
              </View>
            ) : null}
            {notes.map(plainRow)}
          </View>
        </InQueueListContext>
      ) : null}
    </ComposerTrackScroll>
  );
}

function rowKey(row: QueueRowView): string {
  return row.id;
}

/** An icon beside text that truncates keeps its size; the text gives up the width. */
function LineIcon({ children }: { children: ReactNode }): ReactElement {
  return <View style={styles.lineIcon}>{children}</View>;
}

function SenderIcon({ icon }: { icon: QueueRowView["icon"] }): ReactElement {
  let Icon = ThemedBot;
  if (icon === "change_request") Icon = ThemedGitPullRequest;
  else if (icon === "command") Icon = ThemedSquareTerminal;
  return <Icon size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />;
}

function QueueRowContent({ row, lines }: { row: QueueRowView; lines: number }): ReactElement {
  return (
    <>
      {row.label ? (
        <View style={styles.meta}>
          <LineIcon>
            <SenderIcon icon={row.icon} />
          </LineIcon>
          <Text style={styles.metaText} numberOfLines={1}>
            {row.label}
          </Text>
        </View>
      ) : null}
      {row.preview ? (
        <Text style={styles.preview} numberOfLines={lines} ellipsizeMode="tail">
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

/** The row's ⋮, which opens its page in the panel's menu. */
function QueueRowMenuButton({ row }: { row: QueueRowView }): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const { anchorRef, open } = useMenuSubTrigger({
    id: rowPageId(row.id),
    disabled: row.disabled,
  });
  return (
    <View ref={anchorRef} collapsable={false}>
      <ToolbarButton
        label={t("composer.queue.actions")}
        tooltipSide="top"
        compact={isCompact}
        disabled={row.disabled}
        onPress={open}
        testID={`composer-queue-menu-${row.id}`}
      >
        <ThemedMoreVertical
          size={paneContentToolbarIconSize(isCompact)}
          uniProps={mutedIconColorMapping}
        />
      </ToolbarButton>
    </View>
  );
}

/**
 * One queued message inside its hover target. The drag grip shows while the pointer is over the
 * row, keyboard focus is inside it, or the row is dragged, and always where there is no hover.
 */
const QueueRow = memo(function QueueRow({
  row,
  canMove,
  hasGripRail,
  dragging,
  onEdit,
  onCancel,
  onSendNow,
}: {
  row: QueueRowView;
  canMove: boolean;
  /** Some row of the panel has a grip, so every row keeps its text level with that one's. */
  hasGripRail: boolean;
  dragging: boolean;
  onEdit: (messageId: string) => void;
  onCancel: (messageId: string) => void;
  onSendNow: (messageId: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const iconSize = paneContentToolbarIconSize(isCompact);
  const handleEdit = useCallback(() => onEdit(row.id), [onEdit, row.id]);
  const handleCancel = useCallback(() => onCancel(row.id), [onCancel, row.id]);
  const handleSendNow = useCallback(() => onSendNow(row.id), [onSendNow, row.id]);
  const inList = useContext(InQueueListContext);
  const [isHovered, setIsHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setIsHovered(true), []);
  const handlePointerLeave = useCallback(() => setIsHovered(false), []);
  // Focus events bubble from the row's controls, so tabbing onto the grip reveals it.
  const [hasFocus, setHasFocus] = useState(false);
  const handleFocus = useCallback(() => setHasFocus(true), []);
  const handleBlur = useCallback(() => setHasFocus(false), []);
  const revealsWithoutHover = useRevealsWithoutHover();
  const gripVisible = isHovered || hasFocus || dragging || revealsWithoutHover;

  return (
    <View
      style={styles.hoverTarget}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <View
        style={[
          styles.row,
          hasGripRail && styles.rowBesideGrip,
          (isHovered || dragging) && styles.rowActive,
        ]}
        role="listitem"
      >
        {canMove ? (
          <DragHandle
            accessibilityLabel={t("composer.queue.reorder")}
            style={gripVisible ? styles.dragHandle : styles.dragHandleHidden}
            testID={`composer-queue-drag-${row.id}`}
          >
            <ThemedGripVertical size={DRAG_GRIP_SIZE} uniProps={extraMutedIconColorMapping} />
          </DragHandle>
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
            <QueueRowContent row={row} lines={ROW_MESSAGE_LINES} />
          </PressHighlight>
        ) : (
          <View style={styles.body}>
            <QueueRowContent row={row} lines={ROW_MESSAGE_LINES} />
          </View>
        )}
        <View style={styles.actions}>
          {inList && (isCompact || canMove) ? <QueueRowMenuButton row={row} /> : null}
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
});

function rowPageId(messageId: string): string {
  return `message-${messageId}`;
}

/**
 * The page behind each row's ⋮: reordering without a drag, and on a phone also Edit and Remove.
 * Four buttons in the row left its text half of a phone's width, with Remove beside Send now.
 */
export function useQueueRowPages({
  rows,
  notes,
  canMove,
  ...target
}: QueueTarget & {
  rows: readonly QueueRowView[];
  notes: readonly QueueRowView[];
  canMove: boolean;
}): MenuPageDefinition[] {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const actions = useQueueRowActions(target, rows);
  return useMemo(() => {
    const page = (row: QueueRowView, index: number | null): MenuPageDefinition => ({
      id: rowPageId(row.id),
      title: t("composer.queue.actions"),
      hoverIntent: false,
      scrollable: true,
      content: (
        <QueueRowPage
          row={row}
          index={index}
          count={rows.length}
          onMove={actions.onMove}
          onEdit={isCompact && row.canEdit ? actions.onEdit : undefined}
          onRemove={isCompact ? actions.onCancel : undefined}
          showsMessage={isCompact}
        />
      ),
    });
    // On a wide screen the page only moves, so with nothing to move there is no page.
    if (!isCompact && !canMove) return [];
    return [
      ...rows.map((row, index) => page(row, canMove ? index : null)),
      ...notes.map((row) => page(row, null)),
    ];
  }, [actions, canMove, isCompact, notes, rows, t]);
}

function QueueRowPage({
  row,
  index,
  count,
  onMove,
  onEdit,
  onRemove,
  showsMessage,
}: {
  row: QueueRowView;
  /** Null when the message has nowhere to move. */
  index: number | null;
  count: number;
  onMove: (messageId: string, toIndex: number) => void;
  onEdit?: (messageId: string) => void;
  onRemove?: (messageId: string) => void;
  /** On a phone the page takes the list's place, so it says which message it is about. */
  showsMessage: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { goBack } = useMenuContext("QueueRowPage");
  const handleEdit = useCallback(() => onEdit?.(row.id), [onEdit, row.id]);
  const handleRemove = useCallback(() => {
    goBack();
    onRemove?.(row.id);
  }, [goBack, onRemove, row.id]);
  return (
    <>
      {showsMessage ? (
        <View style={styles.pageMessage}>
          <QueueRowContent row={row} lines={PAGE_MESSAGE_LINES} />
        </View>
      ) : null}
      {onEdit ? (
        <MenuItem leading={editIcon} onSelect={handleEdit}>
          {t("composer.queue.edit")}
        </MenuItem>
      ) : null}
      {index === null ? null : (
        <MoveItems messageId={row.id} index={index} count={count} onMove={onMove} />
      )}
      {onRemove ? (
        <MenuItem leading={removeIcon} destructive closeOnSelect={false} onSelect={handleRemove}>
          {t("composer.queue.cancel")}
        </MenuItem>
      ) : null}
    </>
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
  const { goBack } = useMenuContext("MoveItems");
  // Back to the list, which shows where the message stands now.
  const moveTo = useCallback(
    (toIndex: number) => {
      goBack();
      onMove(messageId, toIndex);
    },
    [goBack, messageId, onMove],
  );
  const handleMoveToTop = useCallback(() => moveTo(0), [moveTo]);
  const handleMoveUp = useCallback(() => moveTo(index - 1), [index, moveTo]);
  const handleMoveDown = useCallback(() => moveTo(index + 1), [index, moveTo]);
  return (
    <>
      <MenuItem
        leading={moveToTopIcon}
        disabled={index === 0}
        closeOnSelect={false}
        onSelect={handleMoveToTop}
      >
        {t("composer.queue.moveToTop")}
      </MenuItem>
      <MenuItem
        leading={moveUpIcon}
        disabled={index === 0}
        closeOnSelect={false}
        onSelect={handleMoveUp}
      >
        {t("composer.queue.moveUp")}
      </MenuItem>
      <MenuItem
        leading={moveDownIcon}
        disabled={index === count - 1}
        closeOnSelect={false}
        onSelect={handleMoveDown}
      >
        {t("composer.queue.moveDown")}
      </MenuItem>
    </>
  );
}

const styles = StyleSheet.create((theme) => {
  const dragHandle = {
    position: "absolute",
    left: 0,
    width: theme.spacing[6],
    top: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  } as const;
  return {
    track: {
      gap: theme.spacing[2],
      paddingVertical: theme.spacing[1],
    },
    // Level with the panel's title.
    status: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
      paddingHorizontal: theme.spacing[3],
      paddingVertical: theme.spacing[1],
    },
    muted: {
      flexShrink: 1,
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    hoverTarget: {
      position: "relative",
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
      marginHorizontal: theme.spacing[1],
      paddingHorizontal: theme.spacing[2],
      paddingVertical: theme.spacing[2],
      borderRadius: theme.borderRadius.md,
    },
    // The grip hangs in the row's leading padding, so revealing it on hover moves nothing.
    rowBesideGrip: {
      paddingLeft: theme.spacing[6],
    },
    rowActive: {
      backgroundColor: theme.colors.surface2,
    },
    dragHandle,
    dragHandleHidden: { ...dragHandle, opacity: 0 },
    pageMessage: {
      gap: theme.spacing[1],
      paddingHorizontal: theme.spacing[3],
      paddingBottom: theme.spacing[2],
    },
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
  };
});
