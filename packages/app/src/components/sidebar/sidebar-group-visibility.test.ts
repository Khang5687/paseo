import { array, assert as assertProperty, constantFrom, nat, property } from "fast-check";
import { describe, expect, it } from "vitest";
import type { SidebarStateBucket } from "@/hooks/sidebar-workspaces-view-model";
import { lastOpenWorkspaceKeys } from "./project-last-chat";
import {
  createWorkspaceVisibilityPolicy,
  partitionSidebarGroupRows,
  resolveSidebarGroupVisibility,
  type SidebarGroupVisibilityPolicy,
} from "./sidebar-group-visibility";

interface Item {
  id: number;
  key: string;
  serverId: string;
  workspaceId: string;
  statusBucket: SidebarStateBucket;
}

const serverId = "host-a";

function rows(statuses: readonly SidebarStateBucket[], rowServerId = serverId): Item[] {
  return statuses.map((statusBucket, index) => ({
    id: index + 1,
    key: `${rowServerId}:workspace-${index + 1}`,
    serverId: rowServerId,
    workspaceId: `workspace-${index + 1}`,
    statusBucket,
  }));
}

const workspacePolicy: SidebarGroupVisibilityPolicy<Item> = {
  kind: "workspaces",
  getStatusBucket: (item) => item.statusBucket,
};

function selectVisibility(input: {
  items: readonly Item[];
  expanded: boolean;
  collapsed: boolean;
  policy: SidebarGroupVisibilityPolicy<Item>;
  activeSelectionKey: string | null;
}) {
  const partitioned = partitionSidebarGroupRows({
    items: input.items,
    collapsed: input.collapsed,
    expanded: input.expanded,
    policy: input.policy,
    toRow: (item) => item,
    order: null,
    listTestID: "list",
    moreTestID: "more",
  });
  return resolveSidebarGroupVisibility(partitioned, input.activeSelectionKey);
}

/** What a folded group shows while a chat of another project is open. */
function foldedRows(items: readonly Item[], lastOpen: Item): readonly Item[] {
  const lastOpenKeys = lastOpenWorkspaceKeys({
    byProject: { shop: lastOpen, site: { serverId, workspaceId: "elsewhere" } },
    projectViewKeys: ["shop", "site"],
    groupedByProject: true,
    openProjectViewKey: "site",
  });
  const entries = new Map(items.map((item) => [item.key, item]));
  const policy = createWorkspaceVisibilityPolicy<{ workspaceKey: string; item: Item }>(
    entries,
    lastOpenKeys,
  );
  const partitioned = partitionSidebarGroupRows({
    items: items.map((item) => ({ workspaceKey: item.key, item })),
    collapsed: false,
    expanded: false,
    policy,
    toRow: ({ item }) => item,
    order: null,
    listTestID: "list",
    moreTestID: "more",
  });
  return resolveSidebarGroupVisibility(partitioned, null).items;
}

const chatStates = constantFrom<SidebarStateBucket[]>("done", "running", "attention");

it("rule: the chat last open in a project stays in its list, in its own place", () => {
  assertProperty(
    property(array(chatStates, { minLength: 10, maxLength: 30 }), nat(29), (states, pick) => {
      const items = rows(states);
      const lastOpen = items[pick % items.length]!;
      const shown = foldedRows(items, lastOpen);
      expect(shown).toContain(lastOpen);
      expect(shown).toEqual(items.filter((item) => shown.includes(item)));
    }),
  );
});

it("keeps a read chat that sits at row 22 of 25 when he opens a chat elsewhere", () => {
  const items = rows(Array(25).fill("done"));
  expect(foldedRows(items, items[21]!)).toEqual([...items.slice(0, 7), items[21]]);
});

it("keeps only the chosen project's last open chat when the list is not grouped by project", () => {
  const byProject = { shop: { serverId, workspaceId: "a" }, site: { serverId, workspaceId: "b" } };
  const flat = { byProject, groupedByProject: false, openProjectViewKey: null };
  expect(lastOpenWorkspaceKeys({ ...flat, projectViewKeys: ["shop", "site"] })).toEqual(new Set());
  expect(lastOpenWorkspaceKeys({ ...flat, projectViewKeys: ["site"] })).toEqual(
    new Set([`${serverId}:b`]),
  );
});

it("leaves the open project to the row its folded group leads with", () => {
  const byProject = { shop: { serverId, workspaceId: "a" }, site: { serverId, workspaceId: "b" } };
  expect(
    lastOpenWorkspaceKeys({
      byProject,
      groupedByProject: true,
      projectViewKeys: ["shop", "site"],
      openProjectViewKey: "site",
    }),
  ).toEqual(new Set([`${serverId}:a`]));
});

describe("partitionSidebarGroupRows & resolveSidebarGroupVisibility", () => {
  it("leads with a hidden open row while keeping the baseline order", () => {
    const items = rows(Array(9).fill("done"));
    const result = selectVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      activeSelectionKey: items[8]!.key,
    });

    expect(result.leading).toBe(items[8]);
    expect(result.items).toEqual(items.slice(0, 7));
    expect(result.more).toEqual({ expanded: false, hiddenCount: 1, testID: "more" });
  });

  it("leaves selected rows in place when they are already in the baseline", () => {
    const items = rows([...Array(8).fill("done"), "running", "done"]);
    const expected = [...items.slice(0, 7), items[8]];

    for (const selectedIndex of [2, 8]) {
      const result = selectVisibility({
        items,
        expanded: false,
        collapsed: false,
        policy: workspacePolicy,
        activeSelectionKey: items[selectedIndex]!.key,
      });

      expect(result.leading).toBeNull();
      expect(result.items).toEqual(expected);
      expect(result.more).toEqual({ expanded: false, hiddenCount: 2, testID: "more" });
    }
  });

  it("shows the whole group without a toggle when the open row is the only hidden row", () => {
    const items = rows(Array(8).fill("done"));
    const result = selectVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      activeSelectionKey: items[7]!.key,
    });

    expect(result.leading).toBeNull();
    expect(result.items).toEqual(items);
    expect(result.more).toBeNull();
  });

  it("keeps expanded groups in their original order", () => {
    const items = rows(Array(9).fill("done"));
    const result = selectVisibility({
      items,
      expanded: true,
      collapsed: false,
      policy: workspacePolicy,
      activeSelectionKey: items[8]!.key,
    });

    expect(result.leading).toBeNull();
    expect(result.items).toEqual(items);
    expect(result.more).toEqual({ expanded: true, hiddenCount: 1, testID: "more" });
  });

  it("applies the twenty-row limit to pinned groups", () => {
    const items = rows(Array(22).fill("done"));
    const result = selectVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: { kind: "pinned" },
      activeSelectionKey: items[21]!.key,
    });

    expect(result.leading).toBe(items[21]);
    expect(result.items).toEqual(items.slice(0, 20));
    expect(result.more).toEqual({ expanded: false, hiddenCount: 1, testID: "more" });
  });

  it("preserves the current limit when selection is null", () => {
    const items = rows(Array(8).fill("done"));
    const result = selectVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      activeSelectionKey: null,
    });

    expect(result.leading).toBeNull();
    expect(result.items).toEqual(items.slice(0, 7));
    expect(result.more).toEqual({ expanded: false, hiddenCount: 1, testID: "more" });
  });

  it("matches the open row by server and workspace key identity", () => {
    const items = rows(Array(9).fill("done"), "host-b");
    const result = selectVisibility({
      items,
      expanded: false,
      collapsed: false,
      policy: workspacePolicy,
      activeSelectionKey: `${serverId}:${items[8]!.workspaceId}`,
    });

    expect(result.leading).toBeNull();
    expect(result.items).toEqual(items.slice(0, 7));
    expect(result.more).toEqual({ expanded: false, hiddenCount: 2, testID: "more" });
  });

  it("folds a collapsed group to the open workspace's row, wherever it sits", () => {
    const items = rows(Array(9).fill("done"));

    for (const selectedIndex of [0, 8]) {
      const result = selectVisibility({
        items,
        expanded: true,
        collapsed: true,
        policy: workspacePolicy,
        activeSelectionKey: items[selectedIndex]!.key,
      });

      expect(result).toEqual({
        leading: items[selectedIndex],
        items: [],
        order: null,
        listTestID: null,
        leadingListTestID: undefined,
        more: null,
      });
    }
  });

  it("folds a collapsed group to nothing when the open workspace is elsewhere", () => {
    const items = rows(Array(3).fill("running"));
    const result = selectVisibility({
      items,
      expanded: false,
      collapsed: true,
      policy: { kind: "pinned" },
      activeSelectionKey: `${serverId}:somewhere-else`,
    });

    expect(result).toEqual({
      leading: null,
      items: [],
      order: null,
      listTestID: null,
      leadingListTestID: undefined,
      more: null,
    });
  });

  it("peeks nothing when collapsed without an open workspace or when the open one is on another host", () => {
    const items = rows(["running"], "host-b");
    expect(
      selectVisibility({
        items,
        expanded: false,
        collapsed: true,
        policy: workspacePolicy,
        activeSelectionKey: null,
      }).leading,
    ).toBeNull();
    expect(
      selectVisibility({
        items,
        expanded: false,
        collapsed: true,
        policy: workspacePolicy,
        activeSelectionKey: `${serverId}:${items[0]!.workspaceId}`,
      }).leading,
    ).toBeNull();
  });
});
