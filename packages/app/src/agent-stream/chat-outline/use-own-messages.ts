import { useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useSessionStreamStore } from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";
import type { NearBottom } from "../near-bottom";
import {
  findCurrentMessage,
  hasPromptGap,
  listOutlineMessages,
  readLoadedPrompts,
  type OutlineMessage,
} from "./messages";
import type { ActivePromptSource } from "./model";
import { keepPromptIndex, PromptIndex, type PromptIndexState } from "./prompt-index";

/** Lines that show at rest ask for the whole chat once its opening has settled. */
const QUIET_DELAY_MS = 1000;
const NO_MESSAGES: OutlineMessage[] = [];

export interface OwnMessagesInput {
  serverId: string;
  agentId: string;
  epoch: string | null;
  rewindSeq: number | null;
  tail: readonly StreamItem[];
  getHead: () => readonly StreamItem[];
  /** Nothing is before the first loaded row or after the last one. */
  hasBothEnds: boolean;
  /** `now` when a list is on screen or about to be, `quiet` for lines that show at rest. */
  wanted: "no" | "quiet" | "now";
}

export interface OwnMessages {
  /** Every message sent to the agent, oldest first. Empty while nothing wants them. */
  all: OutlineMessage[];
  /** The ones no script sent. */
  own: OutlineMessage[];
  status: PromptIndexState["status"];
  retry: () => void;
}

/**
 * Where the loaded rows without a hole begin, up to the newest one. A jump far back loads its own
 * stretch of the chat, and what lies between is not there.
 */
function useLoadedStretch(serverId: string, agentId: string) {
  const from = useSessionStreamStore(
    (state) => state.sessions[serverId]?.agentTimelineCursor.get(agentId)?.startSeq ?? 0,
  );
  const hasHoles = useSessionStreamStore(
    (state) =>
      state.sessions[serverId]?.agentTimelineCursor.get(agentId)?.retainedRanges !== undefined,
  );
  return { from, hasHoles };
}

/** What the loaded rows know at once, and the rest from the host. Costs nothing while unwanted. */
export function useOwnMessages(input: OwnMessagesInput): OwnMessages {
  const { serverId, agentId, epoch, rewindSeq, tail, getHead, hasBothEnds, wanted } = input;
  const { from, hasHoles } = useLoadedStretch(serverId, agentId);
  // The loaded rows are the whole chat, so its host has nothing to add.
  const allLoaded = hasBothEnds && !hasHoles;
  const index = useMemo(
    () =>
      keepPromptIndex(
        `${serverId}:${agentId}`,
        () =>
          new PromptIndex(() => {
            const client = getHostRuntimeStore().getClient(serverId);
            if (!client) return Promise.reject(new Error("Host disconnected"));
            return client.listAgentTimelinePrompts(agentId);
          }),
      ),
    [agentId, serverId],
  );
  useLayoutEffect(() => {
    // An opening chat has no epoch yet. What was kept for it stays until its history says otherwise.
    if (epoch !== null) index.follow({ epoch, rewindSeq });
  }, [epoch, index, rewindSeq]);
  const { status, prompts } = useSyncExternalStore(index.subscribe, index.getState, index.getState);

  const isWanted = wanted !== "no" && epoch !== null;
  const loaded = useMemo(
    () => (isWanted ? readLoadedPrompts([...tail, ...getHead()], epoch) : []),
    [epoch, getHead, isWanted, tail],
  );
  const stretch = useMemo(() => loaded.filter((prompt) => prompt.seq >= from), [from, loaded]);
  const ask = useCallback(() => {
    if (!allLoaded) index.need(stretch);
  }, [allLoaded, index, stretch]);
  useEffect(() => {
    // A failed ask waits for the reader. New rows of a running reply never retry it.
    if (!isWanted || index.getState().status === "failed") return;
    if (wanted === "now") {
      ask();
      return;
    }
    const timer = setTimeout(ask, QUIET_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ask, index, isWanted, wanted]);
  const askAgain = useStableEvent(() => {
    if (index.getState().status === "failed") ask();
  });
  const isOpen = isWanted && wanted === "now";
  useEffect(() => {
    if (isOpen) askAgain();
  }, [askAgain, isOpen]);

  const all = useMemo(
    () =>
      isWanted
        ? listOutlineMessages({
            indexed: prompts,
            loaded,
            complete: allLoaded || (status === "ready" && !hasPromptGap(prompts, stretch)),
          })
        : NO_MESSAGES,
    [allLoaded, isWanted, loaded, prompts, status, stretch],
  );
  const own = useMemo(() => all.filter((message) => !message.fromScript), [all]);
  return useMemo(
    () => ({ all, own, status: allLoaded ? "ready" : status, retry: ask }),
    [all, allLoaded, ask, own, status],
  );
}

/** Which message the reader is at. Renders only when that changes, not on every row passed. */
export function useCurrentMessage(
  messages: readonly OutlineMessage[],
  reading: ActivePromptSource,
  nearBottom: NearBottom,
): number {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopReading = reading.subscribe(listener);
      const stopNearBottom = nearBottom.subscribe(listener);
      return () => {
        stopReading();
        stopNearBottom();
      };
    },
    [nearBottom, reading],
  );
  const read = () => findCurrentMessage(messages, nearBottom.get() ? null : reading.getActiveSeq());
  return useSyncExternalStore(subscribe, read, read);
}
