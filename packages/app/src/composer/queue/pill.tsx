import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import Check from "lucide-react-native/icons/check";
import Hourglass from "lucide-react-native/icons/hourglass";
import ListEnd from "lucide-react-native/icons/list-end";
import ListX from "lucide-react-native/icons/list-x";
import NotepadText from "lucide-react-native/icons/notepad-text";
import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { useAgentQueue, type AgentQueueModel, type AgentQueueSnapshot } from "@/agent-queue";
import { selectQueueWaitsForCompaction } from "@/agent-stream/compaction/model";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PILL_ICON_SIZE } from "@/components/ui/pill";
import type { SendBehavior } from "@/composer/input/state";
import { ComposerTrackPill, type ComposerTrackPillSegment } from "@/composer/tracks";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useSettings } from "@/hooks/use-settings";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useSessionStore, useSessionStreamStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { resolveProviderLabel } from "@/utils/provider-definitions";
import { litIconColorMapping } from "./flight-layer";
import { useQueueMessageBox, type QueueMessageBox } from "./message-box";
import { QueuePillFrame, useQueuePillMotion, type QueuePillMotion } from "./pill-motion";
import { useSettledNotes } from "./settled-notes";
import { useQueueTapGuard } from "./tap-guard";
import { ComposerQueueTrack, useQueueRowPages } from "./track";
import { presentQueue, queuePillText, type QueuePillText, type QueueRowView } from "./view";

const ThemedCheck = withUnistyles(Check);
const ThemedHourglass = withUnistyles(Hourglass);
const ThemedListEnd = withUnistyles(ListEnd);
const ThemedListX = withUnistyles(ListX);
const ThemedNotepadText = withUnistyles(NotepadText);
const ThemedPause = withUnistyles(Pause);
const ThemedPlay = withUnistyles(Play);

/** The pill's icon in its own colour, and in the one that stands on the accent. */
interface PillIcon {
  resting: ReactElement;
  lit: ReactElement;
}
const SENT_ICON: PillIcon = {
  resting: <ThemedCheck size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />,
  lit: <ThemedCheck size={PILL_ICON_SIZE} uniProps={litIconColorMapping} />,
};
const WAITS_ICON: PillIcon = {
  resting: <ThemedHourglass size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />,
  lit: <ThemedHourglass size={PILL_ICON_SIZE} uniProps={litIconColorMapping} />,
};
const QUEUED_ICON: PillIcon = {
  resting: <ThemedListEnd size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />,
  lit: <ThemedListEnd size={PILL_ICON_SIZE} uniProps={litIconColorMapping} />,
};
const PAUSED_ICON: PillIcon = {
  resting: <ThemedPause size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />,
  lit: <ThemedPause size={PILL_ICON_SIZE} uniProps={litIconColorMapping} />,
};
const notesIcon = <ThemedNotepadText size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const NO_ROWS: readonly QueueRowView[] = [];

interface ComposerQueuePillProps {
  serverId: string;
  agentId: string;
  /**
   * His own messages have the first pill of the row. Notes that scripts and other
   * agents queued get one of their own only while he has none waiting; it stands last.
   */
  holds: "messages" | "notes";
}

/** The messages the host holds for this agent: one pill, and the list behind it. */
export const ComposerQueuePill = memo(function ComposerQueuePill(
  props: ComposerQueuePillProps,
): ReactElement | null {
  const isAvailable = useHostFeatureAvailability(props.serverId, "agentMessageQueue") !== false;
  return isAvailable ? <AvailableQueuePill {...props} /> : null;
});

function AvailableQueuePill({
  serverId,
  agentId,
  holds,
}: ComposerQueuePillProps): ReactElement | null {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const sendBehavior = useSettings((settings) => settings.sendBehavior);
  const { model, queue } = useAgentQueue(serverId, agentId);
  // COMPAT(agentQueueControls): added in fork v0.18.x, remove gate after 2027-12-04.
  // Until the host says, rows from the last visit stand as they did then.
  const canControl = useHostFeatureAvailability(serverId, "agentQueueControls") !== false;
  const box = useQueueMessageBox();
  const view = useQueueView({ serverId, agentId, queue, sendBehavior });
  const { rows, notes } = view;
  const settledNotes = useSettledNotes(notes, queue.status !== "loading");
  const everyRow = useMemo(() => [...rows, ...notes], [notes, rows]);
  const allowsPress = useQueueTapGuard(everyRow);
  const motion = useQueuePillMotion({
    serverId,
    agentId,
    queue,
    rows: holds === "messages" ? rows : NO_ROWS,
  });
  const pages = useQueueRowPages({
    box,
    serverId,
    agentId,
    model,
    rows,
    notes,
    canMove: canControl && rows.length > 1,
    sendBehavior,
  });

  const isPaused = queue.held;
  const hasControls = canControl && everyRow.length > 0;
  const controls = useMemo(
    () =>
      hasControls ? (
        <QueueControls
          box={box}
          model={model}
          held={isPaused}
          isCompact={isCompact}
          allowsPress={allowsPress}
          rows={rows}
          notes={notes}
        />
      ) : null,
    [allowsPress, box, hasControls, isCompact, isPaused, model, notes, rows],
  );
  const hasFailed = queue.status === "error";
  const wasRefused = isPaused && queue.heldReason !== null;
  const hasList =
    holds === "messages"
      ? rows.length > 0 || (hasFailed && notes.length === 0)
      : rows.length === 0 && settledNotes.length > 0;
  const [isOpen, setIsOpen] = useState(false);
  const hasLeftOpen = isOpen && !hasList;
  // A second tap on Send now would press what the sheet covered, such as Stop.
  useLayoutEffect(() => {
    if (!hasLeftOpen) return;
    box.current?.onListLeft();
    setIsOpen(false);
  }, [box, hasLeftOpen]);
  // Emptied, it says so for a moment more, and opens nothing.
  const { isEmptied } = motion;
  if (!hasList && !isEmptied) return null;

  const { title, segment, testID, messages } =
    holds === "notes"
      ? describeNotes(settledNotes.length, queue, t)
      : describeMessages({ rows, queue, notice: view.notice, motion, t });
  const pill = (
    <ComposerTrackPill
      segments={[segment]}
      panelTitle={title}
      panelStatus={null}
      panelTrailing={controls}
      testID={testID}
      pages={pages}
      open={isOpen && hasList}
      onOpenChange={setIsOpen}
      isStill={isEmptied}
      ownScroll
    >
      <ComposerQueueTrack
        box={box}
        serverId={serverId}
        agentId={agentId}
        model={model}
        sendBehavior={sendBehavior}
        view={view}
        held={queue.held}
        wasRefused={wasRefused}
        hasFailed={hasFailed}
        canMove={canControl && rows.length > 1}
        allowsPress={allowsPress}
      />
    </ComposerTrackPill>
  );
  if (!messages) return pill;
  return (
    <QueuePillFrame
      motion={motion}
      isHidden={messages.isHidden}
      isLeaving={isEmptied && motion.isSent}
      litIcon={messages.icon.lit}
      text={messages.text}
    >
      {pill}
    </QueuePillFrame>
  );
}

interface PillLook {
  title: string;
  segment: ComposerTrackPillSegment;
  testID: string;
  /** What the frame of his messages' pill needs. */
  messages: { icon: PillIcon; text: QueuePillText; isHidden: boolean } | null;
}

function describeNotes(count: number, queue: AgentQueueSnapshot, t: TFunction): PillLook {
  const icon = queue.held ? PAUSED_ICON.resting : notesIcon;
  const wasRefused = queue.held && queue.heldReason !== null;
  return {
    title: t("composer.queue.notesHeader", { count }),
    segment: {
      ...(wasRefused ? { bucket: "failed" } : { bucket: null, icon }),
      text: t("composer.queue.notesPill", { count }),
    },
    testID: "composer-queue-notes-pill",
    messages: null,
  };
}

interface QueuedMessages {
  rows: readonly QueueRowView[];
  queue: AgentQueueSnapshot;
  notice: string | null;
  motion: QueuePillMotion;
  t: TFunction;
}

function describeMessages(input: QueuedMessages): PillLook {
  const { rows, queue, motion, t } = input;
  const messages = presentMessages(input);
  const { icon, text } = messages;
  const segment = { text: text.text, shared: { text: text.shared } };
  if (motion.isEmptied) {
    return {
      title: "",
      segment: { ...segment, bucket: null, icon: icon.resting },
      testID: "composer-queue-emptied",
      messages,
    };
  }
  const testID = "composer-queue-pill";
  if (rows.length === 0) {
    return {
      title: t("composer.queue.title"),
      segment: { bucket: "failed", text: t("composer.queue.loadFailed") },
      testID,
      messages,
    };
  }
  const wasRefused = queue.held && queue.heldReason !== null;
  return {
    title: t("composer.queue.header", { count: rows.length }),
    segment: {
      ...segment,
      ...(wasRefused ? { bucket: "failed" } : { bucket: null, icon: icon.resting }),
    },
    testID,
    messages,
  };
}

/** A message on its way to the pill counts when it lands. */
function presentMessages({
  rows,
  queue,
  notice,
  motion: { flying, isSent, isEmptied, lastText },
  t,
}: QueuedMessages): { icon: PillIcon; text: QueuePillText; isHidden: boolean } {
  const counted = flying === null ? rows : rows.filter(({ id }) => id !== flying);
  if (counted.length === 0 && isSent) {
    const text = t("composer.queue.sentPill");
    return { icon: SENT_ICON, text: { text, shared: text }, isHidden: false };
  }
  let icon = QUEUED_ICON;
  if (queue.held) icon = PAUSED_ICON;
  else if (notice) icon = WAITS_ICON;
  if (isEmptied && lastText) return { icon, text: lastText, isHidden: false };
  // The first message has no pill to show yet, only the pill's place.
  const isHidden = counted.length === 0 && rows.length > 0;
  return { icon, text: queuePillText(isHidden ? rows : counted, queue, t), isHidden };
}

/** The queue in his words: whose message each row is, and what holds it. */
function useQueueView({
  serverId,
  agentId,
  queue,
  sendBehavior,
}: {
  serverId: string;
  agentId: string;
  queue: AgentQueueSnapshot;
  sendBehavior: SendBehavior;
}) {
  const { t } = useTranslation();
  const titles = useSessionStore(useShallow(selectSenderTitles(queue.items, serverId)));
  const deliveredIds = useSessionStore((state) =>
    queue.items.length > 0
      ? state.sessions[serverId]?.observedDeliveredQueueIds.get(agentId)
      : undefined,
  );
  const waitsForCompaction = useSessionStreamStore((state) =>
    selectQueueWaitsForCompaction(state.sessions[serverId], agentId, sendBehavior === "queue"),
  );
  const cwd = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))?.cwd;
  });
  const switchesProvider = queue.items.some((item) => item.providerSwitch);
  const { entries: providers } = useProvidersSnapshot(serverId, { cwd, enabled: switchesProvider });
  return useMemo(
    () =>
      presentQueue(queue, {
        t,
        agentTitle: (senderId) => titles[senderId] ?? null,
        providerLabel: (provider) => resolveProviderLabel(provider, providers),
        deliveredIds,
        waitsForCompaction,
      }),
    [deliveredIds, providers, queue, t, titles, waitsForCompaction],
  );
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

function QueueControls({
  box,
  model,
  held,
  isCompact,
  allowsPress,
  rows,
  notes,
}: {
  box: RefObject<QueueMessageBox | null>;
  model: AgentQueueModel;
  held: boolean;
  isCompact: boolean;
  allowsPress: () => boolean;
  rows: readonly QueueRowView[];
  notes: readonly QueueRowView[];
}): ReactElement {
  const hasOnlyNotes = rows.length === 0;
  const { t } = useTranslation();
  const iconSize = paneContentToolbarIconSize(isCompact);
  const handleTogglePaused = useCallback(() => {
    if (!allowsPress()) return;
    model.setPaused(!held).catch(box.current?.onError);
  }, [allowsPress, box, held, model]);
  const handleClear = useCallback(() => {
    const messageBox = box.current;
    if (!allowsPress() || !messageBox) return;
    void (async () => {
      const confirmed = await confirmDialog({
        title: hasOnlyNotes ? t("composer.queue.clearNotes") : t("composer.queue.clearTitle"),
        message: hasOnlyNotes
          ? t("composer.queue.clearNotesMessage")
          : t("composer.queue.clearMessage"),
        confirmLabel: t("composer.queue.clearConfirm"),
        destructive: true,
      });
      if (!confirmed) return;
      // The host's clear takes the whole queue. Clear takes the rows the list's title counted when he
      // tapped: the agent keeps its notes, and he keeps a message he queued since.
      // A row that went out meanwhile is no longer there to take away.
      await Promise.all(
        (hasOnlyNotes ? notes : rows)
          .filter((row) => !row.disabled)
          .map((row) => model.withdraw(row.id, { optimistic: true })),
      );
    })().catch(messageBox.onError);
  }, [allowsPress, box, hasOnlyNotes, model, notes, rows, t]);
  return (
    <>
      {hasOnlyNotes && !held ? null : (
        <ToolbarButton
          label={held ? t("composer.queue.resume") : t("composer.queue.pause")}
          tooltipSide="top"
          compact={isCompact}
          onPress={handleTogglePaused}
          testID="composer-queue-pause-toggle"
        >
          {held ? (
            <ThemedPlay size={iconSize} uniProps={mutedIconColorMapping} />
          ) : (
            <ThemedPause size={iconSize} uniProps={mutedIconColorMapping} />
          )}
        </ToolbarButton>
      )}
      <ToolbarButton
        label={hasOnlyNotes ? t("composer.queue.clearNotes") : t("composer.queue.clear")}
        tooltipSide="top"
        compact={isCompact}
        onPress={handleClear}
        testID="composer-queue-clear"
      >
        <ThemedListX size={iconSize} uniProps={mutedIconColorMapping} />
      </ToolbarButton>
    </>
  );
}
