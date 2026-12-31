// Runs on a worker thread, one per history; see history-reader.ts. It works only when asked for the
// next batch. An error ends the thread and reaches the daemon as the worker's `error` event.
import { parentPort, workerData } from "node:worker_threads";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { limitAgentTimelineItemContent } from "../../agent-timeline-content.js";
import { streamOmpHistory, type OmpHistoryReplay, type OmpHistoryStreamInput } from "./history.js";

export interface OmpHistoryBatch {
  events: AgentStreamEvent[];
  /** Set on the last batch. */
  replay?: OmpHistoryReplay;
}

const BATCH_EVENTS = 32;

const history = streamOmpHistory(workerData as OmpHistoryStreamInput);

/** The daemon bounds every item it stores. Doing it here keeps the rest off its thread. */
function bounded(event: AgentStreamEvent): AgentStreamEvent {
  if (event.type === "timeline") {
    return { ...event, item: limitAgentTimelineItemContent(event.item) };
  }
  if (event.type === "provider_subagent" && event.event.type === "timeline") {
    const item = limitAgentTimelineItemContent(event.event.item);
    return { ...event, event: { ...event.event, item } };
  }
  return event;
}

async function nextBatch(): Promise<OmpHistoryBatch> {
  const events: AgentStreamEvent[] = [];
  while (events.length < BATCH_EVENTS) {
    const next = await history.next();
    if (next.done) return { events, replay: next.value };
    events.push(bounded(next.value));
  }
  return { events };
}

parentPort!.on("message", async () => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- not a window
  parentPort!.postMessage(await nextBatch());
});
