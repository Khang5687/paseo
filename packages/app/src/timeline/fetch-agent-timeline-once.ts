import type {
  DaemonClient,
  FetchAgentTimelineOptions,
  FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import { TIMELINE_FETCH_TIMEOUT_MS } from "@/timeline/timeline-fetch-policy";

interface OpenFetches {
  byRequest: Map<string, Promise<FetchAgentTimelinePayload>>;
  /** The newest ask per chat and direction. The next one for the same pair waits for it. */
  lastByDirection: Map<string, Promise<FetchAgentTimelinePayload>>;
}

const openByClient = new WeakMap<object, OpenFetches>();

export interface TimelineReadOptions {
  /**
   * Send a new request even when an identical one is open. The host may have read the answer to
   * that one before whatever this read is for.
   */
  fresh?: boolean;
}

/**
 * Asks for a page of a chat's history, with one request per chat and direction on the wire. The
 * same ask joins the open one, unless it is `fresh`; any other ask waits its turn. The host answers
 * in order over one connection, so a second request cannot arrive sooner. On a slow link it only
 * adds to the queue the first one waits in. An ask that waited fails with the one before it, so a
 * lost connection leaves nothing behind to send on the next.
 */
export function fetchAgentTimelineOnce(
  client: Pick<DaemonClient, "fetchAgentTimeline">,
  agentId: string,
  request: FetchAgentTimelineOptions = {},
  options?: TimelineReadOptions,
): Promise<FetchAgentTimelinePayload> {
  let open = openByClient.get(client);
  if (!open) {
    open = { byRequest: new Map(), lastByDirection: new Map() };
    openByClient.set(client, open);
  }
  const { byRequest, lastByDirection } = open;

  const requestKey = `${agentId}:${JSON.stringify(request)}`;
  const existing = byRequest.get(requestKey);
  if (existing && !options?.fresh) return existing;

  const send = () =>
    client.fetchAgentTimeline(agentId, { ...request, timeout: TIMELINE_FETCH_TIMEOUT_MS });
  const directionKey = `${agentId}:${request.direction ?? "tail"}`;
  const previous = lastByDirection.get(directionKey);
  const fetch = previous ? previous.then(send) : send();
  byRequest.set(requestKey, fetch);
  lastByDirection.set(directionKey, fetch);
  const clear = () => {
    if (byRequest.get(requestKey) === fetch) byRequest.delete(requestKey);
    if (lastByDirection.get(directionKey) === fetch) lastByDirection.delete(directionKey);
  };
  void fetch.then(clear, clear);
  return fetch;
}
