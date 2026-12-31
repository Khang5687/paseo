import type { DaemonDatabase } from "../../database/index.js";
import { AgentTimeline } from "./internal/agent-timeline.js";
import {
  cancelRunningChildren,
  deleteUnfinishedImports,
  SqliteTimelineBackend,
} from "./internal/sqlite-backend.js";

export {
  AgentTimeline,
  type DeliveryEvidence,
  type DeliveryKeys,
  type SearchPage,
  TimelineClosedError,
  TimelineHistoryChangedError,
  TimelineProviderSwitchPendingError,
  TimelineRewindBoundaryError,
  TimelineRewindPendingError,
  TimelineRewindSegmentBoundaryError,
  TimelineRewindTargetError,
  type TimelineAppendResult,
  type TimelineChild,
  type TimelineCommit,
  type TimelineEntry,
  type TimelineHead,
  type TimelineImportResult,
  type TimelinePrompts,
  type TimelineIngestResult,
  type TimelineProviderSwitchCommit,
  type TimelineProviderSwitchIntent,
  type TimelineReconcileResult,
  type TimelineRetirement,
  type TimelineRetirementCommit,
  type TimelineRewindCompletion,
  type TimelineRewindIntent,
  type TimelineRewindVerdict,
  type TimelineScope,
  type TimelineSearchLocation,
  type TimelineSearchOptions,
  type TimelineSearchResult,
  type TimelineSeed,
  type TimelineWalkBackOptions,
} from "./internal/agent-timeline.js";
export {
  readTimelineMessageHead,
  readTimelineMessageHeads,
  readTimelineMessages,
  timelineSchema,
  type TimelineMessage,
  type TimelineMessageHead,
} from "./internal/sqlite-backend.js";

export { SearchPageBuilder, searchableBlocks } from "./internal/search.js";

/**
 * The daemon's timeline, stored in the daemon database. Open the database with `timelineSchema`.
 * It opens with no child running: a child runs inside its agent's runtime, and none has started.
 */
export function createStoredAgentTimeline(database: DaemonDatabase): AgentTimeline {
  deleteUnfinishedImports(database);
  cancelRunningChildren(database);
  return new AgentTimeline(new SqliteTimelineBackend(database));
}
