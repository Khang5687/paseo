import { describe, expect, it } from "vitest";
import type { AgentMessagesSearchPayload } from "@getpaseo/client/internal/daemon-client";
import {
  DEFAULT_MESSAGE_SEARCH_FILTERS,
  excludesHost,
  hostFilter,
  messageSearchFacets,
  type MessageSearchFilters,
} from "./filters";
import { indexingProgress, mergeHostPages, type HostMessagePage } from "./merge";

type Result = AgentMessagesSearchPayload["results"][number];

function result(agentId: string, at: string, extra: Partial<Result> = {}): Result {
  return {
    agentId,
    title: agentId,
    provider: "claude",
    status: "idle",
    archivedAt: null,
    workspaceId: null,
    workspaceName: null,
    projectId: null,
    projectName: null,
    labels: {},
    moreCount: 0,
    hit: { epoch: "e", seq: 1, role: "assistant", at, snippet: "x", ranges: [] },
    ...extra,
  };
}

function page(
  serverId: string,
  results: Result[],
  extra: Partial<AgentMessagesSearchPayload> = {},
): HostMessagePage {
  return {
    serverId,
    payload: {
      requestId: "r",
      results,
      nextCursor: null,
      indexing: { indexed: 5, total: 5, backfill: "done" },
      error: null,
      ...extra,
    },
  };
}

describe("mergeHostPages", () => {
  it("orders chats from every host by their newest match, not by host", () => {
    const merged = mergeHostPages([
      page("mac", [result("a", "2026-12-01T00:00:00Z"), result("b", "2026-11-01T00:00:00Z")]),
      page("omen", [result("c", "2026-12-05T00:00:00Z")]),
    ]);
    expect(merged.matches.map((match) => `${match.serverId}/${match.agentId}`)).toEqual([
      "omen/c",
      "mac/a",
      "mac/b",
    ]);
    expect(merged.hasMore).toBe(false);
  });

  it("says more exist when any host has another page", () => {
    const merged = mergeHostPages([
      page("mac", []),
      page("omen", [result("c", "2026-12-05T00:00:00Z")], { nextCursor: 20 }),
    ]);
    expect(merged.hasMore).toBe(true);
  });
});

describe("indexingProgress", () => {
  it("adds up hosts still reading old chats", () => {
    expect(
      indexingProgress([
        page("mac", [], { indexing: { indexed: 3, total: 10, backfill: "reading" } }),
        page("omen", []),
      ]),
    ).toEqual({ indexed: 8, total: 15 });
  });

  it("is null once every host searched everything", () => {
    expect(indexingProgress([page("mac", []), page("omen", [])])).toBeNull();
  });
});

describe("message search filters", () => {
  const project: MessageSearchFilters["project"] = {
    key: "paseo",
    name: "paseo",
    idsByServer: { mac: "proj-mac", omen: "proj-omen" },
  };

  it("asks each host for the project under that host's own ID", () => {
    const filters: MessageSearchFilters = { ...DEFAULT_MESSAGE_SEARCH_FILTERS, project };
    expect(hostFilter(filters, "mac", 0)).toEqual({ projectIds: ["proj-mac"] });
    expect(hostFilter(filters, "omen", 0)).toEqual({ projectIds: ["proj-omen"] });
  });

  it("skips hosts the host chip or the project leaves out", () => {
    expect(excludesHost({ ...DEFAULT_MESSAGE_SEARCH_FILTERS, serverIds: ["mac"] }, "omen")).toBe(
      true,
    );
    expect(excludesHost({ ...DEFAULT_MESSAGE_SEARCH_FILTERS, project }, "box")).toBe(true);
    expect(excludesHost({ ...DEFAULT_MESSAGE_SEARCH_FILTERS, project }, "omen")).toBe(false);
  });

  it("sends archived and date only when they narrow the search", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    expect(hostFilter(DEFAULT_MESSAGE_SEARCH_FILTERS, "mac", now)).toEqual({});
    expect(
      hostFilter(
        { ...DEFAULT_MESSAGE_SEARCH_FILTERS, archived: "only", date: "week", author: "user" },
        "mac",
        now,
      ),
    ).toEqual({ archived: "only", since: "2026-12-03T00:00:00.000Z", author: "user" });
  });

  it("keeps a chosen provider and label on offer when no result has them", () => {
    const facets = messageSearchFacets([{ provider: "codex", labels: { topic: "search" } }], {
      ...DEFAULT_MESSAGE_SEARCH_FILTERS,
      provider: "omp",
      label: { key: "role", value: "main" },
    });
    expect(facets.providers).toEqual(["codex", "omp"]);
    expect(facets.labels).toEqual([
      { key: "role", value: "main" },
      { key: "topic", value: "search" },
    ]);
  });
});
