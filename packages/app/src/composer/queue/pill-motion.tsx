import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type { View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import type { AgentQueueSnapshot } from "@/agent-queue";
import { boundsOf } from "@/composer/bounds";
import { ComposerPillRowContext, useSharesPillRow } from "@/composer/pill-styles";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useSessionStore } from "@/stores/session-store";
import { FLIGHT_MS, LitPillBody } from "./flight-layer";
import { useQueueFlights, useQueueMessageBox } from "./message-box";
import { nextPillState, readQueueChange, RESTING_PILL, type SeenQueue } from "./pill-state";
import { queuePillText, type QueuePillText, type QueueRowView } from "./view";

/** How long the pill keeps the accent colour, for someone who looks up late. */
const LIT_MS = 1_500;
const LIT_FADE_MS = 300;
const SENT_FADE_MS = 150;
/** The chat shows a message the agent took within this time of its leaving the queue. */
const UNSURE_MS = 400;
const SWELL_SCALE = 1.05;
const HALF_SWELL = { duration: 100 };

export interface QueuePillMotion {
  /** Goes on the pill's frame: where a message lands. */
  frameRef: RefObject<View | null>;
  /** The message under way, which the pill does not count yet. */
  flying: string | null;
  /** One more for each thing the pill takes the accent colour for. */
  lit: number;
  /** One more for each message that landed. */
  landed: number;
  /** The agent took the last message a moment ago. */
  isSent: boolean;
  /** Nothing is left in the pill, and it still says what became of the last message. */
  isEmptied: boolean;
  /** Its last words, for while that is not known yet. */
  lastText: QueuePillText | null;
}

/**
 * Shows that a message he queues here gets into the pill, and that the agent takes it. A chat that
 * opens with a queue, a message from his other device and the notes of others just stand there.
 */
export function useQueuePillMotion({
  serverId,
  agentId,
  queue,
  rows,
}: {
  serverId: string;
  agentId: string;
  queue: AgentQueueSnapshot;
  rows: readonly QueueRowView[];
}): QueuePillMotion {
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const flights = useQueueFlights();
  const box = useQueueMessageBox();
  const row = useContext(ComposerPillRowContext);
  const showStart = row?.showStart;
  const placeAtStart = row?.placeAtStart;
  const frameRef = useRef<View>(null);
  const [state, dispatch] = useReducer(nextPillState, RESTING_PILL);
  const [lastText, setLastText] = useState<QueuePillText | null>(null);
  const { flying, queuedHere, isSent, unsure, lit, landed } = state;

  const seen = useRef<{
    queue: SeenQueue;
    rows: readonly QueueRowView[];
    text: QueuePillText;
  } | null>(null);
  // Before the paint: the pill never shows a count that has yet to land.
  useLayoutEffect(() => {
    const waiting = rows.map(({ id }) => id);
    const steps = new Map(queue.items.map((item) => [item.id, item.state]));
    const now: SeenQueue = {
      isLive: queue.status === "ready",
      messages: waiting.map((id) => ({
        id,
        isDispatching: steps.get(id) === "dispatching",
        isBusy: queue.busy.has(id),
      })),
    };
    const before = seen.current;
    seen.current = { queue: now, rows, text: queuePillText(rows, queue, t) };
    const own = flights.takeQueued(waiting);
    const hasLost = before?.queue.messages.some(({ id }) => !waiting.includes(id)) ?? false;
    if (own === null && !hasLost) return;
    const change = readQueueChange(
      before?.queue ?? now,
      now,
      queue.busy,
      readDelivered(serverId, agentId),
    );
    if (before && change.unsure.length > 0) setLastText(before.text);
    dispatch({ type: "changed", waiting, queuedHere: own, flies: !reducedMotion, change });
  }, [agentId, flights, queue, reducedMotion, rows, serverId, t]);

  // However far he had swiped the row, what he queues here shows.
  useEffect(() => {
    if (queuedHere === 0) return;
    showStart?.();
    flights.say(t("composer.queue.saysQueued", { count: seen.current?.rows.length ?? 1 }));
  }, [flights, queuedHere, showStart, t]);

  useEffect(() => {
    if (flying === null) return undefined;
    let landing: ReturnType<typeof setTimeout> | undefined;
    // The first message opens the phone's line, so its place is known a frame later.
    const frame = requestAnimationFrame(() => {
      const from = boundsOf(box.current?.readSendButton());
      const to = frameRef.current && placeAtStart?.(frameRef.current);
      const message = seen.current?.rows.find(({ id }) => id === flying);
      if (!from?.width || !to || !message) {
        dispatch({ type: "landed" });
        return;
      }
      const words = message.preview.replace(/\s+/g, " ").trim() || (message.attachmentLabel ?? "");
      flights.start({ id: flying, words, from, to });
      landing = setTimeout(() => dispatch({ type: "landed" }), FLIGHT_MS);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(landing);
    };
  }, [box, flights, flying, placeAtStart]);
  useLayoutEffect(() => {
    if (flying === null) flights.land();
  }, [flights, flying]);
  useEffect(() => () => flights.clear(), [flights]);

  const isEmpty = rows.length === 0;
  useEffect(() => {
    if (unsure.length === 0) return undefined;
    const look = () => {
      const delivered = readDelivered(serverId, agentId);
      if (unsure.some((id) => delivered?.has(id))) {
        dispatch({ type: "found taken", isLast: isEmpty });
      }
    };
    const stop = useSessionStore.subscribe(look);
    look();
    const timer = setTimeout(() => dispatch({ type: "gave up" }), UNSURE_MS);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [agentId, isEmpty, serverId, unsure]);

  useEffect(() => {
    if (!isSent) return undefined;
    flights.say(t("composer.queue.sentPill"));
    const timer = setTimeout(() => dispatch({ type: "sent was read" }), LIT_MS + SENT_FADE_MS);
    return () => clearTimeout(timer);
  }, [flights, isSent, lit, t]);

  const isEmptied = isEmpty && (isSent || unsure.length > 0);
  return useMemo(
    () => ({ frameRef, flying, lit, landed, isSent, isEmptied, lastText }),
    [flying, isEmptied, isSent, landed, lastText, lit],
  );
}

function readDelivered(serverId: string, agentId: string): ReadonlySet<string> | undefined {
  return useSessionStore.getState().sessions[serverId]?.observedDeliveredQueueIds.get(agentId);
}

/** The pill where a message lands: it swells for it, and takes the accent colour for a while. */
export function QueuePillFrame({
  motion: { frameRef, landed, lit },
  isHidden,
  isLeaving,
  litIcon,
  text,
  children,
}: {
  motion: QueuePillMotion;
  /** Its place is there for the first message, which is still on its way. */
  isHidden: boolean;
  /** It says "Sent", and goes when that has been read. */
  isLeaving: boolean;
  /** The pill's icon in the colour that stands on the accent. */
  litIcon: ReactElement;
  text: QueuePillText;
  children: ReactNode;
}): ReactElement {
  const reducedMotion = useReducedMotion();
  const rowWidth = useContext(ComposerPillRowContext)?.width;
  const scale = useSharedValue(1);
  const swell = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  const shownLanded = useRef(landed);
  useLayoutEffect(() => {
    if (shownLanded.current === landed) return;
    shownLanded.current = landed;
    const width = boundsOf(frameRef.current)?.width;
    if (reducedMotion || !width) return;
    // The row cuts what goes past its ends, so a pill as wide as the row has no room to swell.
    const room = rowWidth ? Math.max(1, rowWidth / width) : SWELL_SCALE;
    const peak = Math.min(SWELL_SCALE, room);
    scale.set(withSequence(withTiming(peak, HALF_SWELL), withTiming(1, HALF_SWELL)));
  }, [frameRef, landed, reducedMotion, rowWidth, scale]);
  const swellStyle = useMemo(() => [motionStyles.swell, swell], [swell]);
  const frameStyle = useMemo(
    () => [isHidden && motionStyles.hidden, isLeaving && motionStyles.leaving],
    [isHidden, isLeaving],
  );
  return (
    <Animated.View
      ref={frameRef}
      style={frameStyle}
      pointerEvents="box-none"
      collapsable={false}
      testID="composer-queue-pill-frame"
    >
      <Animated.View style={swellStyle} pointerEvents="box-none">
        {children}
        {lit > 0 && !isHidden ? <PillLight key={lit} icon={litIcon} text={text} /> : null}
      </Animated.View>
    </Animated.View>
  );
}

/** Lies over the pill with the same words, so that only its opacity has to move. */
function PillLight({
  icon,
  text,
}: {
  icon: ReactElement;
  text: QueuePillText;
}): ReactElement | null {
  const sharesRow = useSharesPillRow();
  const [isOut, setIsOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsOut(true), LIT_MS + LIT_FADE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (isOut) return null;
  return (
    <Animated.View
      style={motionStyles.light}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      testID="composer-queue-pill-light"
    >
      <LitPillBody icon={icon} text={sharesRow ? text.shared : text.text} />
    </Animated.View>
  );
}

// Plain styles: Reanimated's views must not carry theme-driven ones (docs/unistyles.md).
const motionStyles = {
  hidden: { opacity: 0 },
  // The row begins where the pill does.
  swell: { transformOrigin: "left center" },
  light: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    animationName: { to: { opacity: 0 } },
    animationDuration: LIT_FADE_MS,
    animationDelay: LIT_MS,
    animationTimingFunction: "ease",
    animationFillMode: "forwards",
  },
  leaving: {
    animationName: { to: { opacity: 0 } },
    animationDuration: SENT_FADE_MS,
    animationDelay: LIT_MS,
    animationTimingFunction: "ease-out",
    animationFillMode: "forwards",
  },
} as const;
