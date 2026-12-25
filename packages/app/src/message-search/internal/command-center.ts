import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CommandCenterContributionResult,
  CommandCenterFootnote,
  CommandCenterMessageResult,
} from "@/command-center/results";
import { rememberListBehind } from "@/archived-chat/list-behind";
import type { CommandCenterSublist } from "@/command-center/contributions";
import type { CommandCenterMessageMatches } from "@/command-center/sections";
import { COMMAND_CENTER_MESSAGES_SUBLIST_ID } from "@/command-center/sublist";
import type { CommandCenterTab } from "@/command-center/tabs";
import { useToast } from "@/contexts/toast-context";
import { useHosts } from "@/runtime/host-runtime";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { clearCommandCenterFocusRestoreElement } from "@/utils/command-center-focus-restore";
import {
  DEFAULT_MESSAGE_SEARCH_FILTERS,
  messageSearchFacets,
  useMessageSearchFilters,
  type MessageSearchFacets,
  type MessageSearchFilters,
} from "./filters";
import type { MessageIndexingProgress, MessageMatch } from "./merge";
import { openMessageMatch } from "./open";
import { useMessageSearch } from "./use-message-search";

/** All asks each host for a few more than it shows, so See all is offered when there are more. */
const PREVIEW_LIMIT = 6;
/** The full list asks each host for this many chats, the most a host sends. */
const LIST_LIMIT = 100;
const LINE_SHOWN_MS = 6000;
const DONE_SHOWN_MS = 3000;
export const MESSAGE_SEARCH_FADE_MS = 700;

type LinePhase = "shown" | "fading" | "hidden";

/**
 * The indexing line: how far the hosts are reading old chats while they are, then that every
 * chat was searched. Each fades after a while; a new query shows it again.
 */
function useIndexingFootnote(
  query: string,
  indexing: MessageIndexingProgress | null,
): CommandCenterFootnote | null {
  const { t } = useTranslation();
  const reading = indexing !== null;
  const wasReading = useRef(false);
  const [state, setState] = useState<{ phase: LinePhase; done: boolean }>({
    phase: "hidden",
    done: false,
  });
  useEffect(() => {
    let done: boolean;
    if (reading) done = false;
    else if (wasReading.current) done = true;
    else return;
    wasReading.current = reading;
    setState({ phase: "shown", done });
    const shownMs = done ? DONE_SHOWN_MS : LINE_SHOWN_MS;
    const fade = setTimeout(() => setState({ phase: "fading", done }), shownMs);
    const hide = setTimeout(
      () => setState({ phase: "hidden", done }),
      shownMs + MESSAGE_SEARCH_FADE_MS,
    );
    return () => {
      clearTimeout(fade);
      clearTimeout(hide);
    };
  }, [query, reading]);
  if (!query || state.phase === "hidden") return null;
  const text =
    indexing && !state.done
      ? t("messageSearch.reading", { indexed: indexing.indexed, total: indexing.total })
      : t("messageSearch.allSearched");
  return { text, fading: state.phase === "fading" };
}

export interface MessageSearchCommandCenter {
  matches: CommandCenterMessageMatches | undefined;
  /** Still searching for the current query. */
  pending: boolean;
  /** What the More chip offers, from the chats found. */
  facets: MessageSearchFacets;
  /** What the full list says before anything is typed; null elsewhere. */
  emptyText: string | null;
}

/**
 * Message search as Command Center shows it: All's preview under Workspaces, or the full list
 * See all opens, under the filter chips.
 */
export function useMessageSearchCommandCenter(input: {
  query: string;
  open: boolean;
  sublist: CommandCenterSublist | null;
  tab: CommandCenterTab;
}): MessageSearchCommandCenter {
  const { t } = useTranslation();
  const toast = useToast();
  const listing = input.sublist?.kind === "messages";
  const previewing = input.sublist === null && input.tab === "all" && input.query.trim() !== "";
  const listFilters = useMessageSearchFilters((state) => state.filters);
  const filters: MessageSearchFilters = listing ? listFilters : DEFAULT_MESSAGE_SEARCH_FILTERS;
  const search = useMessageSearch({
    query: input.query,
    filters,
    limit: listing ? LIST_LIMIT : PREVIEW_LIMIT,
    enabled: input.open && (listing || previewing),
  });
  const hosts = useHosts();
  const hostLabels = useMemo(
    () => new Map(hosts.map((host) => [host.serverId, host.label])),
    [hosts],
  );
  const indexingFootnote = useIndexingFootnote(input.query.trim(), search.indexing);
  const facets = useMemo(
    () => messageSearchFacets(search.matches, listFilters),
    [listFilters, search.matches],
  );
  const { query, tab } = input;

  const results = useMemo(
    () =>
      search.matches.map((match: MessageMatch): CommandCenterMessageResult => {
        const host = hostLabels.get(match.serverId) ?? match.serverId;
        const open = (find: boolean) => {
          // Its host sleeps, so the chat cannot open; say when it will.
          if (match.heldBy) {
            toast.show(t("messageSearch.opensWhenAwake", { host }));
            return;
          }
          if (match.workspaceId && match.archivedAt !== null) {
            rememberListBehind(
              { serverId: match.serverId, workspaceId: match.workspaceId },
              {
                tab,
                query,
                sublist: listing
                  ? { id: COMMAND_CENTER_MESSAGES_SUBLIST_ID, openedDirectly: false }
                  : null,
              },
            );
          }
          clearCommandCenterFocusRestoreElement();
          useKeyboardShortcutsStore.getState().setCommandCenterOpen(false);
          openMessageMatch(match, query, find);
        };
        return {
          kind: "message",
          id: `message:${match.serverId}:${match.agentId}`,
          title: match.title?.trim() || t("messageSearch.untitled"),
          subtitle: [match.projectName ?? match.workspaceName, hostLabels.get(match.serverId)]
            .filter(Boolean)
            .join(" · "),
          at: new Date(match.hit.at),
          snippet: match.hit.snippet,
          ranges: match.hit.ranges.map((range) => ({
            start: range.start,
            length: range.end - range.start,
          })),
          moreCount: match.moreCount,
          archived: match.archivedAt !== null,
          asleep: match.heldBy ? t("messageSearch.asleep", { host }) : null,
          run: () => open(false),
          openAll: () => open(true),
        };
      }),
    [hostLabels, listing, query, search.matches, t, tab, toast],
  );

  const seeAll = useMemo(
    (): CommandCenterContributionResult => ({
      kind: "contribution",
      id: "message-search:see-all",
      contribution: {
        id: "message-search:see-all",
        group: "message-search",
        groupRank: 0,
        rank: 0,
        keywords: [],
        visibility: "always",
        presentation: { kind: "action", title: t("messageSearch.seeAll") },
        sublist: {
          kind: "messages",
          id: COMMAND_CENTER_MESSAGES_SUBLIST_ID,
          title: t("messageSearch.title"),
          placeholder: t("messageSearch.placeholder"),
        },
      },
    }),
    [t],
  );

  const footnotes: CommandCenterFootnote[] = [
    ...search.unreached.map((host) => ({ text: t("messageSearch.notReached", { host }) })),
    ...search.asleep.map(({ host, holder }) => ({
      text: t("messageSearch.searchedCopy", { host, holder }),
    })),
    ...search.outdated.map((host) => ({ text: t("messageSearch.outdated", { host }) })),
    ...(listing && search.hasMore
      ? [{ text: t("messageSearch.limited", { count: LIST_LIMIT }) }]
      : []),
    ...(indexingFootnote ? [indexingFootnote] : []),
  ];
  const shown = listing || results.length > 0 || footnotes.length > 0;
  return {
    matches: shown
      ? {
          title: t("messageSearch.title"),
          results,
          seeAll: listing || results.length === 0 ? null : seeAll,
          footnotes,
        }
      : undefined,
    pending: search.pending,
    facets,
    emptyText: listing && !input.query.trim() ? t("messageSearch.typeToSearch") : null,
  };
}
