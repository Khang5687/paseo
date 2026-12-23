// Count is projected timeline items, not delta chunks. Fetch responses never return
// tool lifecycle deltas; `sourceSeqRanges` maps projected items back to source seqs.
export const TIMELINE_FETCH_PAGE_SIZE = 40;

// How long a page may take to arrive. The host's answer is never lost while the connection
// lives, only slow, and a dead connection fails the request by itself. Giving up at the usual 60 s
// asked again while the first answer was still in the link's queue, so the second one queued
// behind it and the chat fell further behind.
export const TIMELINE_FETCH_TIMEOUT_MS = 5 * 60_000;
