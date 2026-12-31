import type { AgentAttentionReason } from "@getpaseo/protocol/agent-attention-notification";

export const PRESENCE_THRESHOLD_MS = 180_000;

// An error alerts only on a chat the user wrote to within this window. Cleanup jobs and other
// agents wake old chats, and their errors (a spent usage limit, say) are not the user's problem.
export const ERROR_ALERT_USER_MESSAGE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ClientPresenceState {
  deviceType: "web" | "mobile";
  appVisible: boolean;
  lastActivityAtMs: number | null;
  focusedAgentId: string | null;
  focusedTerminalId: string | null;
}

export type AttentionFocusTarget = { kind: "agent"; id: string } | { kind: "terminal"; id: string };

export interface NotificationPlan {
  inAppRecipientIndex: number | null;
  shouldPush: boolean;
  // The client on which the user is looking at the target, so nothing alerts him. Having nobody to
  // notify is not suppression. A computer comes before a phone, which he may just have put away.
  watchedOnIndex: number | null;
  // A phone on which he looks at it too, in case that computer turns out to be locked.
  alsoWatchedOnPhoneIndex?: number;
}

interface ComputeNotificationPlanInput {
  allStates: ClientPresenceState[];
  // A present, app-visible client focused on the attention target suppresses the
  // notification entirely. Pass null when the target should not suppress notifications.
  focusTarget: AttentionFocusTarget | null;
  // Whether a push notification is allowed when no client is present.
  pushEligible: boolean;
  // No push and no in-app alert at all; the attention itself still reaches every client.
  quiet?: boolean;
  nowMs: number;
}

/**
 * Browsers and the desktop app raise a system notification, hidden or not. A phone shows alerts
 * only as pushes, and it stays connected for a while after the user leaves its app.
 */
export function canReachUser(state: ClientPresenceState): boolean {
  return state.deviceType !== "mobile" || state.appVisible;
}

function isFocusedOnTarget(
  state: ClientPresenceState,
  target: AttentionFocusTarget | null,
): boolean {
  if (target === null) {
    return false;
  }
  if (target.kind === "agent") {
    return state.focusedAgentId === target.id;
  }
  return state.focusedTerminalId === target.id;
}

export function computeNotificationPlan({
  allStates,
  focusTarget,
  pushEligible,
  nowMs,
  quiet = false,
}: ComputeNotificationPlanInput): NotificationPlan {
  if (quiet) {
    return { inAppRecipientIndex: null, shouldPush: false, watchedOnIndex: null };
  }
  let mostRecentPresentIndex: number | null = null;
  let mostRecentPresentAtMs = Number.NEGATIVE_INFINITY;
  let watchedOnComputer: number | null = null;
  let watchedOnPhone: number | null = null;

  for (const [clientIndex, state] of allStates.entries()) {
    const clampedActivityAtMs =
      state.lastActivityAtMs === null ? null : Math.min(state.lastActivityAtMs, nowMs);
    const isPresent =
      clampedActivityAtMs !== null && nowMs - clampedActivityAtMs <= PRESENCE_THRESHOLD_MS;

    if (!isPresent || !canReachUser(state)) {
      continue;
    }

    if (state.appVisible && isFocusedOnTarget(state, focusTarget)) {
      if (state.deviceType === "mobile") watchedOnPhone ??= clientIndex;
      else watchedOnComputer = clientIndex;
    }

    if (clampedActivityAtMs > mostRecentPresentAtMs) {
      mostRecentPresentIndex = clientIndex;
      mostRecentPresentAtMs = clampedActivityAtMs;
    }
  }

  const watchedOnIndex = watchedOnComputer ?? watchedOnPhone;
  if (watchedOnIndex !== null) {
    return {
      inAppRecipientIndex: null,
      shouldPush: false,
      watchedOnIndex,
      ...(watchedOnComputer !== null && watchedOnPhone !== null
        ? { alsoWatchedOnPhoneIndex: watchedOnPhone }
        : {}),
    };
  }

  if (mostRecentPresentIndex !== null) {
    return {
      inAppRecipientIndex: mostRecentPresentIndex,
      shouldPush: false,
      watchedOnIndex: null,
    };
  }

  return { inAppRecipientIndex: null, shouldPush: pushEligible, watchedOnIndex: null };
}

export function isPushEligibleAttentionReason(_reason: AgentAttentionReason): boolean {
  return true;
}

// Messages from other agents, schedules and change-request updates are recorded as tool calls,
// not user messages, so lastUserMessageAt counts the user's own words only.
export function isQuietAgentError(input: {
  reason: AgentAttentionReason;
  lastUserMessageAt: Date | null;
  nowMs: number;
}): boolean {
  if (input.reason !== "error") return false;
  if (input.lastUserMessageAt === null) return true;
  return input.nowMs - input.lastUserMessageAt.getTime() > ERROR_ALERT_USER_MESSAGE_WINDOW_MS;
}
