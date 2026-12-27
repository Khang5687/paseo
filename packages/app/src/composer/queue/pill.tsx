import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import Hourglass from "lucide-react-native/icons/hourglass";
import ListEnd from "lucide-react-native/icons/list-end";
import ListX from "lucide-react-native/icons/list-x";
import NotepadText from "lucide-react-native/icons/notepad-text";
import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { useAgentQueue, type AgentQueueModel } from "@/agent-queue";
import { selectQueueWaitsForCompaction } from "@/agent-stream/compaction/model";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PILL_ICON_SIZE } from "@/components/ui/pill";
import type { SendBehavior } from "@/composer/input/state";
import { ComposerPillRowContext } from "@/composer/pill-styles";
import { ComposerTrackPill, type ComposerTrackPillSegment } from "@/composer/tracks";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useSettings } from "@/hooks/use-settings";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useSessionStore, useSessionStreamStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { resolveProviderLabel } from "@/utils/provider-definitions";
import { useQueueMessageBox, type QueueMessageBox } from "./message-box";
import { useSettledNotes } from "./settled-notes";
import { useQueueTapGuard } from "./tap-guard";
import { ComposerQueueTrack, useQueueRowPages } from "./track";
import { presentQueue, queuePillText, type QueueRowView } from "./view";

const ThemedHourglass = withUnistyles(Hourglass);
const ThemedListEnd = withUnistyles(ListEnd);
const ThemedListX = withUnistyles(ListX);
const ThemedNotepadText = withUnistyles(NotepadText);
const ThemedPause = withUnistyles(Pause);
const ThemedPlay = withUnistyles(Play);
const waitsIcon = <ThemedHourglass size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const queuedIcon = <ThemedListEnd size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const notesIcon = <ThemedNotepadText size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const pausedIcon = <ThemedPause size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />;

interface ComposerQueuePillProps {
  serverId: string;
  agentId: string;
  /**
   * His own messages have their pill near the start of the row. Notes that scripts and other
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
  useShowOwnMessage(rows, queue.busy);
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
  const isShown =
    holds === "messages"
      ? rows.length > 0 || (hasFailed && notes.length === 0)
      : rows.length === 0 && settledNotes.length > 0;
  const [isOpen, setIsOpen] = useState(false);
  const hasLeftOpen = isOpen && !isShown;
  // A second tap on Send now would press what the sheet covered, such as Stop.
  useLayoutEffect(() => {
    if (!hasLeftOpen) return;
    box.current?.onListLeft();
    setIsOpen(false);
  }, [box, hasLeftOpen]);
  if (!isShown) return null;

  let icon = holds === "notes" ? notesIcon : queuedIcon;
  if (isPaused) icon = pausedIcon;
  else if (view.notice) icon = waitsIcon;
  const mark = wasRefused ? ({ bucket: "failed" } as const) : { bucket: null, icon };
  let segment: ComposerTrackPillSegment;
  let title: string;
  if (holds === "notes") {
    title = t("composer.queue.notesHeader", { count: settledNotes.length });
    segment = {
      ...mark,
      text: t("composer.queue.notesPill", { count: settledNotes.length }),
    };
  } else if (rows.length === 0) {
    title = t("composer.queue.title");
    segment = { bucket: "failed", text: t("composer.queue.loadFailed") };
  } else {
    title = t("composer.queue.header", { count: rows.length });
    const { text, shared } = queuePillText(rows, queue, t);
    segment = {
      ...mark,
      text,
      shared: { text: shared },
    };
  }
  return (
    <ComposerTrackPill
      segments={[segment]}
      panelTitle={title}
      panelStatus={null}
      panelTrailing={controls}
      testID={holds === "messages" ? "composer-queue-pill" : "composer-queue-notes-pill"}
      pages={pages}
      open={isOpen}
      onOpenChange={setIsOpen}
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
  queue: ReturnType<typeof useAgentQueue>["queue"];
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

/** What he queues here shows at once, however far he had swiped the row. */
function useShowOwnMessage(rows: readonly QueueRowView[], busy: ReadonlySet<string>): void {
  const showStart = useContext(ComposerPillRowContext)?.showStart;
  const known = useRef<ReadonlySet<string>>(new Set(rows.map((row) => row.id)));
  useEffect(() => {
    // Only a message on its way from this device is new and busy at the same time.
    const isQueuedHere = rows.some((row) => !known.current.has(row.id) && busy.has(row.id));
    known.current = new Set(rows.map((row) => row.id));
    if (isQueuedHere) showStart?.();
  }, [busy, rows, showStart]);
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
