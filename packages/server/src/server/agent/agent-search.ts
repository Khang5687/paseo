import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import type { AgentSnapshotPayload } from "../messages.js";
import { isSameOrDescendantPath } from "../path-utils.js";
import type { AgentManager, ManagedAgent } from "./agent-manager.js";
import type { AgentRow, AgentStorage, StoredAgentRecord } from "./agent-storage.js";

/** Newest agents a search reads; older ones need a narrower filter. */
export const AGENT_SEARCH_SCAN_LIMIT = 2000;
/** Agents matched between two turns of the event loop. A cold record can cost milliseconds of disk. */
const SCAN_BATCH_SIZE = 20;

export type AgentSearchField = "title" | "labels" | "firstUserMessage" | "lastAssistantMessage";

// Ordered by weight. A word found in the title says more about the thread than the
// same word somewhere in its last reply.
const FIELDS: readonly { field: AgentSearchField; weight: number }[] = [
  { field: "title", weight: 8 },
  { field: "labels", weight: 4 },
  { field: "firstUserMessage", weight: 2 },
  { field: "lastAssistantMessage", weight: 1 },
];

const SNIPPET_CHARS = 160;
const SNIPPET_LEAD_CHARS = 60;

export type AgentSearchText = Partial<Record<AgentSearchField, string | null>>;

export interface AgentSearchTextMatch {
  score: number;
  matchedFields: AgentSearchField[];
  snippet: { field: AgentSearchField; text: string };
}

export interface AgentSearchMatch extends AgentSearchTextMatch {
  agent: AgentSnapshotPayload;
}

export interface AgentSearchResult {
  matches: AgentSearchMatch[];
  scanned: number;
  truncated: boolean;
}

export interface AgentSearchSource {
  manager: Pick<AgentManager, "listAgents" | "getSearchableMessages">;
  storage: Pick<AgentStorage, "get" | "listRows" | "readSearchableMessages">;
  projectLive(agent: ManagedAgent): Promise<AgentSnapshotPayload>;
  projectStored(record: StoredAgentRecord): AgentSnapshotPayload;
}

export interface AgentSearchOptions {
  query: string;
  includeArchived: boolean;
  cwd?: string;
  workspaceId?: string;
  provider?: string;
  sinceHours?: number;
  limit: number;
  scanLimit?: number;
  now?: number;
}

interface Candidate {
  id: string;
  updatedAt: number;
  live: ManagedAgent | null;
  row: AgentRow | null;
}

export function tokenizeAgentSearchQuery(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

function buildSnippet(text: string, lower: string, tokens: readonly string[]): string {
  const phraseIndex = tokens.length > 1 ? lower.indexOf(tokens.join(" ")) : -1;
  const anchor =
    phraseIndex >= 0
      ? phraseIndex
      : Math.min(
          ...tokens.map((token) => lower.indexOf(token)).filter((index) => index >= 0),
          text.length,
        );
  const start = Math.max(0, Math.min(anchor - SNIPPET_LEAD_CHARS, text.length - SNIPPET_CHARS));
  const end = Math.min(text.length, start + SNIPPET_CHARS);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/**
 * Score one agent's text against the query words. Every word must appear in some
 * field. Each word scores the weight of the best field holding it; a field holding
 * every word, and a field holding the words as one phrase, add bonuses.
 */
export function matchAgentSearchText(
  text: AgentSearchText,
  tokens: readonly string[],
): AgentSearchTextMatch | null {
  if (tokens.length === 0) return null;
  const fields = FIELDS.flatMap(({ field, weight }) => {
    const value = text[field];
    if (!value) return [];
    // Collapsed whitespace lets a multi-word query match across line breaks as a phrase.
    const normalized = value.replace(/\s+/g, " ").trim();
    return normalized ? [{ field, weight, text: normalized, lower: normalized.toLowerCase() }] : [];
  });

  let score = 0;
  const matched = new Set<AgentSearchField>();
  for (const token of tokens) {
    const holders = fields.filter((entry) => entry.lower.includes(token));
    if (holders.length === 0) return null;
    for (const holder of holders) matched.add(holder.field);
    score += holders[0]!.weight;
  }

  const counts = fields.map((entry) => ({
    entry,
    count: tokens.filter((token) => entry.lower.includes(token)).length,
  }));
  const complete = counts.find(({ count }) => count === tokens.length)?.entry;
  if (complete) score += complete.weight;
  if (tokens.length > 1) {
    const phrase = tokens.join(" ");
    const phraseHolder = fields.find((entry) => entry.lower.includes(phrase));
    if (phraseHolder) score += phraseHolder.weight * 2;
  }

  const snippetEntry =
    complete ??
    counts.reduce((best, current) => (current.count > best.count ? current : best)).entry;
  return {
    score,
    matchedFields: FIELDS.map(({ field }) => field).filter((field) => matched.has(field)),
    snippet: {
      field: snippetEntry.field,
      text: buildSnippet(snippetEntry.text, snippetEntry.lower, tokens),
    },
  };
}

function formatLabels(labels: Record<string, string> | undefined): string | null {
  const entries = Object.entries(labels ?? {});
  return entries.length > 0 ? entries.map(([key, value]) => `${key}=${value}`).join(" ") : null;
}

async function readTexts(
  source: AgentSearchSource,
  candidates: readonly Candidate[],
): Promise<AgentSearchText[]> {
  const loaded = await Promise.all(
    candidates.map(({ id }) => source.manager.getSearchableMessages(id)),
  );
  // A record can be hundreds of kilobytes, so only what the timelines do not answer is read.
  const unanswered = candidates.filter((_candidate, index) => {
    const messages = loaded[index];
    return (
      !messages || messages.firstUserMessage === null || messages.lastAssistantMessage === null
    );
  });
  const stored =
    unanswered.length > 0
      ? await source.storage.readSearchableMessages(unanswered.map(({ id }) => id))
      : null;
  return candidates.map(({ id, live, row }, index) => {
    const messages = loaded[index];
    return {
      title: row?.title ?? live?.config.title ?? null,
      labels: formatLabels(live?.labels ?? row?.labels),
      firstUserMessage: messages?.firstUserMessage ?? stored?.get(id)?.firstUserMessage ?? null,
      lastAssistantMessage:
        messages?.lastAssistantMessage ?? stored?.get(id)?.lastAssistantMessage ?? null,
    };
  });
}

async function matchCandidates(
  source: AgentSearchSource,
  candidates: readonly Candidate[],
  tokens: readonly string[],
) {
  const matched: { candidate: Candidate; match: AgentSearchTextMatch }[] = [];
  for (let start = 0; start < candidates.length; start += SCAN_BATCH_SIZE) {
    if (start > 0) await yieldToEventLoop();
    const batch = candidates.slice(start, start + SCAN_BATCH_SIZE);
    for (const [index, text] of (await readTexts(source, batch)).entries()) {
      const match = matchAgentSearchText(text, tokens);
      if (match) matched.push({ candidate: batch[index]!, match });
    }
  }
  return matched;
}

async function readAgent(
  source: AgentSearchSource,
  { id, live }: Candidate,
): Promise<AgentSnapshotPayload | null> {
  if (live) return source.projectLive(live);
  const record = await source.storage.get(id);
  return record && source.projectStored(record);
}

/**
 * Find agents by what they were about. Reads stored records and in-memory timelines
 * only: it never loads a provider runtime or fetches history from a provider.
 */
export async function searchAgents(
  source: AgentSearchSource,
  options: AgentSearchOptions,
): Promise<AgentSearchResult> {
  const tokens = tokenizeAgentSearchQuery(options.query);
  const scanLimit = options.scanLimit ?? AGENT_SEARCH_SCAN_LIMIT;
  const now = options.now ?? Date.now();
  const since = options.sinceHours !== undefined ? now - options.sinceHours * 60 * 60 * 1000 : null;

  const rows = await source.storage.listRows({ includeArchived: true });
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const live = source.manager.listAgents().filter((agent) => !agent.internal);
  const liveIds = new Set(live.map((agent) => agent.id));
  const candidates: Candidate[] = [
    ...live.map((agent) => ({
      id: agent.id,
      updatedAt: agent.updatedAt.getTime(),
      live: agent,
      row: rowsById.get(agent.id) ?? null,
    })),
    ...rows
      .filter((row) => !row.internal && !liveIds.has(row.id))
      .map((row) => ({ id: row.id, updatedAt: Date.parse(row.updatedAt), live: null, row })),
  ].filter((candidate) => {
    const agent = candidate.live ?? candidate.row!;
    if (!options.includeArchived && candidate.row?.archivedAt) return false;
    if (options.workspaceId && agent.workspaceId !== options.workspaceId) return false;
    if (options.provider && agent.provider !== options.provider) return false;
    if (options.cwd && !isSameOrDescendantPath(options.cwd, agent.cwd)) return false;
    return since === null || candidate.updatedAt >= since;
  });

  candidates.sort((left, right) => right.updatedAt - left.updatedAt);
  const scanned = candidates.slice(0, scanLimit);
  const ranked = (await matchCandidates(source, scanned, tokens))
    .sort(
      (left, right) =>
        right.match.score - left.match.score ||
        right.candidate.updatedAt - left.candidate.updatedAt,
    )
    .slice(0, options.limit);

  const matches = await Promise.all(
    ranked.map(async ({ candidate, match }) => {
      const agent = await readAgent(source, candidate);
      return agent && Object.assign(match, { agent });
    }),
  );
  return {
    matches: matches.filter((match) => match !== null),
    scanned: scanned.length,
    truncated: candidates.length > scanLimit,
  };
}

/** The row search_agents returns for one match, whether the search ran here or on a connected host. */
export function toAgentSearchResult({
  agent,
  matchedFields,
  snippet,
}: Pick<AgentSearchMatch, "agent" | "matchedFields" | "snippet">) {
  return {
    agentId: agent.id,
    title: agent.title,
    status: agent.status,
    archivedAt: agent.archivedAt ?? null,
    workspaceId: agent.workspaceId ?? null,
    cwd: agent.cwd,
    provider: agent.provider,
    model: agent.model,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    matchedFields,
    snippet,
  };
}
