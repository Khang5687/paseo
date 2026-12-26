import type { ViewedTimelineOwner } from "@/timeline/viewed-timeline-sync";

const NOOP = () => {};

/** A timeline owner whose host has not caught the opened chat up yet. */
export const PENDING_VIEWED_TIMELINE: ViewedTimelineOwner = {
  getAgentTimelineStatus: () => "pending",
  getAgentTimelineError: () => null,
  isVisible: () => false,
  subscribe: () => NOOP,
  replaceVisibleAgentIds: NOOP,
  replaceOpenTabAgentIds: NOOP,
  retryVisibleAgentTimeline: NOOP,
  setActive: NOOP,
  setConnected: NOOP,
  recoverGap: NOOP,
  dispose: NOOP,
  readAhead: async () => {},
  applyTimelineResponse: () => "discarded",
  applyStreamEvent: NOOP,
  flushStreamAgent: NOOP,
};
