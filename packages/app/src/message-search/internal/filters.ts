import type { AgentMessagesSearchFilter } from "@getpaseo/client/internal/daemon-client";
import type { MessageMatch } from "./merge";
import { create } from "zustand";

export type MessageSearchArchived = "show" | "hide" | "only";
export type MessageSearchDate = "any" | "day" | "week" | "month" | "year";
export type MessageSearchAuthor = "any" | "user" | "assistant";

/**
 * The filters the chip row sets. A project can live on several hosts under a different ID on
 * each, so it names its ID per host.
 */
export interface MessageSearchFilters {
  archived: MessageSearchArchived;
  /** Empty: every host. */
  serverIds: readonly string[];
  project: { key: string; name: string; idsByServer: Readonly<Record<string, string>> } | null;
  date: MessageSearchDate;
  author: MessageSearchAuthor;
  provider: string | null;
  status: string | null;
  label: { key: string; value: string } | null;
}

export const DEFAULT_MESSAGE_SEARCH_FILTERS: MessageSearchFilters = {
  archived: "show",
  serverIds: [],
  project: null,
  date: "any",
  author: "any",
  provider: null,
  status: null,
  label: null,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_SPAN_MS: Record<Exclude<MessageSearchDate, "any">, number> = {
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
  year: 365 * DAY_MS,
};

/** Whether the filters leave `serverId` out entirely, so it is not asked at all. */
export function excludesHost(filters: MessageSearchFilters, serverId: string): boolean {
  if (filters.serverIds.length > 0 && !filters.serverIds.includes(serverId)) return true;
  return filters.project !== null && !(serverId in filters.project.idsByServer);
}

/** What `serverId` is asked for. `now` is rounded, so the request stays stable while typing. */
export function hostFilter(
  filters: MessageSearchFilters,
  serverId: string,
  now: number,
): AgentMessagesSearchFilter {
  const projectId = filters.project?.idsByServer[serverId];
  return {
    ...(filters.archived !== "show" ? { archived: filters.archived } : {}),
    ...(projectId ? { projectIds: [projectId] } : {}),
    ...(filters.date !== "any"
      ? { since: new Date(now - DATE_SPAN_MS[filters.date]).toISOString() }
      : {}),
    ...(filters.author !== "any" ? { author: filters.author } : {}),
    ...(filters.provider ? { providers: [filters.provider] } : {}),
    ...(filters.status ? { statuses: [filters.status] } : {}),
    ...(filters.label ? { labels: { [filters.label.key]: filters.label.value } } : {}),
  };
}

/** What the More chip offers: the providers and labels of the chats found, and what is set. */
export interface MessageSearchFacets {
  providers: string[];
  labels: { key: string; value: string }[];
}

export function messageSearchFacets(
  matches: readonly Pick<MessageMatch, "provider" | "labels">[],
  filters: MessageSearchFilters,
): MessageSearchFacets {
  const providers = new Set<string>(filters.provider ? [filters.provider] : []);
  const labels = new Map<string, { key: string; value: string }>();
  if (filters.label) labels.set(JSON.stringify(filters.label), filters.label);
  for (const match of matches) {
    providers.add(match.provider);
    for (const [key, value] of Object.entries(match.labels)) {
      labels.set(JSON.stringify({ key, value }), { key, value });
    }
  }
  const byText = (left: string, right: string) => left.localeCompare(right);
  return {
    providers: Array.from(providers).sort(byText),
    labels: Array.from(labels.values()).sort(
      (left, right) => byText(left.key, right.key) || byText(left.value, right.value),
    ),
  };
}

/** How many filters under More are set, for the chip's count. */
export function moreFilterCount(filters: MessageSearchFilters): number {
  return [
    filters.author !== "any",
    filters.provider !== null,
    filters.status !== null,
    filters.label !== null,
  ].filter(Boolean).length;
}

interface FilterStore {
  filters: MessageSearchFilters;
  set(patch: Partial<MessageSearchFilters>): void;
  reset(): void;
}

/** The full list's filters. They stay set while the app runs, so coming back keeps them. */
export const useMessageSearchFilters = create<FilterStore>((set) => ({
  filters: DEFAULT_MESSAGE_SEARCH_FILTERS,
  set: (patch) => set(({ filters }) => ({ filters: { ...filters, ...patch } })),
  reset: () => set({ filters: DEFAULT_MESSAGE_SEARCH_FILTERS }),
}));
