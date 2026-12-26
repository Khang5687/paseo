import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useStableEvent } from "@/hooks/use-stable-event";
import { hasMessageJump } from "@/message-search";
import { subscribeLatest, takeLatest } from "@/navigation/open-latest";
import { useNoteFocusStore } from "@/notes/focus-store";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { planTimelinePromptJump } from "@/timeline/timeline-sync-plan";
import type { StreamItem } from "@/types/stream";
import type { NearBottom } from "../near-bottom";
import type { StreamViewportHandle } from "../strategy";
import { ReadingPlace, type Place } from "./model";
import { useReadingPlaceStore } from "./store";

/** Scrolling reports a new row many times a second; the device keeps the one it rests on. */
const SAVE_DELAY_MS = 300;

/** A search result or a note opens the chat somewhere of its own. */
function opensElsewhere(serverId: string, agentId: string): boolean {
  return hasMessageJump(serverId, agentId) || useNoteFocusStore.getState().target !== null;
}

/**
 * Returns the chat to where it was being read when the app was closed. A chat opened for what came
 * in it goes to its end instead. `onShown` tells it the first rows are in place, `report` the row
 * at the top of the screen, and `leave` that the reader asked for another place in this chat.
 */
export function useReadingPlace(input: {
  serverId: string;
  workspaceId: string | null | undefined;
  agentId: string;
  /** The chat is on screen, not kept behind another one. */
  active: boolean;
  epoch: string | null;
  items: readonly StreamItem[];
  followingEnd: NearBottom;
  viewportRef: RefObject<StreamViewportHandle | null>;
  shownMessageIds: { has(messageId: string): boolean };
  revealLoadedMessage(messageId: string): boolean;
}) {
  const { serverId, workspaceId, agentId, active, epoch, items, followingEnd } = input;
  const { shownMessageIds } = input;
  const isConnected = useHostRuntimeIsConnected(serverId);
  const latest = useRef(input);
  latest.current = input;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const visit = useMemo(() => {
    const key = `${serverId}:${agentId}`;
    const save = (next: Place | null) => {
      clearTimeout(timer.current);
      const write = () => useReadingPlaceStore.getState().save(key, next);
      if (next) timer.current = setTimeout(write, SAVE_DELAY_MS);
      else write();
    };
    const model = new ReadingPlace({
      read: () => useReadingPlaceStore.getState().places[key] ?? null,
      save,
      isConnected: () => isHostRuntimeConnected(getHostRuntimeStore().getSnapshot(serverId)),
      load: (target) =>
        getHostRuntimeStore().readAgentTimelineAhead(
          serverId,
          agentId,
          planTimelinePromptJump(target),
        ),
      reveal: (messageId) => latest.current.revealLoadedMessage(messageId),
      isShown: (messageId) => latest.current.shownMessageIds.has(messageId),
      scrollTo: (messageId) => latest.current.viewportRef.current?.scrollToMessage?.(messageId),
    });
    if (opensElsewhere(serverId, agentId)) model.stop();
    return { place: model, isShown: false, isOpen: false, at: null as Place | null };
  }, [agentId, serverId]);

  const goBack = useStableEvent(() => {
    if (visit.isOpen || !visit.isShown || !useReadingPlaceStore.persist.hasHydrated()) return;
    visit.isOpen = visit.place.open(epoch, items);
  });
  // Before the effect that goes back, so an opening chat never moves twice.
  useEffect(() => {
    if (!active) return;
    const goToEnd = () => {
      if (!takeLatest(serverId, workspaceId, agentId)) return;
      visit.isOpen = visit.place.stop();
      // An opening chat follows its end by itself.
      if (visit.isShown) latest.current.viewportRef.current?.scrollToBottom("jump-to-bottom");
    };
    goToEnd();
    return subscribeLatest(goToEnd);
  }, [active, agentId, serverId, visit, workspaceId]);
  useEffect(goBack, [epoch, goBack, isConnected, items, visit, shownMessageIds]);
  useEffect(() => useReadingPlaceStore.persist.onFinishHydration(goBack), [goBack]);
  // The list can report the row at the top before it reports that it stopped following the end.
  // Scrolling away before the chat got back means the reader is already elsewhere.
  useEffect(
    () =>
      followingEnd.subscribe(() => {
        if (!followingEnd.get() && !visit.isOpen) visit.isOpen = visit.place.stop();
        visit.place.report(visit.at, followingEnd.get());
      }),
    [followingEnd, visit],
  );

  return {
    onShown: useStableEvent((visible: boolean) => {
      visit.isShown = visible;
      goBack();
    }),
    leave: useStableEvent(() => {
      visit.isOpen = visit.place.stop();
    }),
    report: useStableEvent((seq: number | null) => {
      visit.at = epoch !== null && seq !== null ? { epoch, seq } : null;
      visit.place.report(visit.at, followingEnd.get());
    }),
  };
}
