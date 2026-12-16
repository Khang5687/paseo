import type { TFunction } from "i18next";
import type { SidebarItemKind } from "@/components/sidebar/sidebar-metrics";
import type { SidebarSort } from "@/components/sidebar/sidebar-sort";
import type { StatusBucket } from "@/hooks/sidebar-status-view-model";
import type { PinnedSidebarKeys } from "@/hooks/use-sidebar-pins";
import type {
  SidebarProjectEntry,
  SidebarStateBucket,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import type { HostBadgeModel } from "@/hosts/appearance";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import type { SidebarProjectHostTarget } from "@/utils/sidebar-project-row-model";
import type { SidebarShortcutModel } from "@/utils/sidebar-shortcuts";

export type WorkspaceRef = Pick<SidebarWorkspaceEntry, "serverId" | "workspaceId">;

export type Fold =
  | { kind: "pinned" | "workspaces" }
  | { kind: "project"; viewKey: string }
  | { kind: "group"; key: string };

export type RowOrder = { kind: "pins" } | { kind: "workspaces"; viewKey: string };

export interface SectionOrder {
  kind: "projects";
}

export type CreateTarget =
  | {
      kind: "inProject";
      host: SidebarProjectHostTarget;
      displayName: string;
      testID: string;
      ghostTestID: string;
    }
  | {
      kind: "noProject";
      serverId: string;
      testID: string;
    };

export type Mark =
  | {
      kind: "icon";
      viewKey: string;
      uri: string | null;
      status: SidebarStateBucket | null;
      /** Fork: every running chat only waits on a job, so the dot turns into the hourglass. */
      waiting: boolean;
    }
  | { kind: "bucket"; bucket: StatusBucket }
  | { kind: "folder" };

export type ProjectHeaderMenu = Pick<SidebarProjectEntry, "viewKey" | "hosts" | "projectName">;

export interface Header {
  level: "section" | "group";
  title: string;
  /** Fork: the muted path hint that tells apart projects sharing a name. */
  titleHint?: string | null;
  label: string;
  mark: Mark | null;
  fold: Fold;
  collapsed: boolean;
  chevron: "afterTitle" | "adaptive" | "trailing";
  ruled?: boolean;
  showRule?: boolean;
  peek?: boolean;
  displayMenu: boolean;
  create: CreateTarget | null;
  menu: ProjectHeaderMenu | null;
  testID: string;
  inlineChevronTestID?: string;
}

export interface SidebarRowModel {
  key: string;
  entry: SidebarWorkspaceEntry;
  project: { name: string; icon: string | null } | null;
  hostBadge: HostBadgeModel | null;
  canPin: boolean;
  selected: boolean;
  /** Only populated while shortcut badges are shown; null otherwise. */
  shortcut: number | null;
  /** Fork: how deep the row sits under its parent thread; 0 for a top-level row. */
  nestingDepth: number;
  /** Fork: child workspaces of this row's thread, folded or not, for the thread fold row. */
  childWorkspaceCount: number;
}

export type Block =
  | { kind: "rows"; items: readonly SidebarRowModel[]; order: RowOrder | null; testID: string }
  | {
      kind: "sections";
      items: readonly SidebarSection[];
      order: SectionOrder | null;
      testID?: string;
    }
  | { kind: "empty"; view: "clearFilters" | "addOrImport" }
  | { kind: "create"; target: Extract<CreateTarget, { kind: "inProject" }> }
  /** Fork: the "More" row that opens the projects folded away as quiet. */
  | { kind: "quietFold"; count: number; open: boolean }
  /** Fork: a muted one-line hint above a list. */
  | { kind: "hint"; text: string; testID: string };

export interface SectionBodySpacing {
  first: SidebarItemKind;
  last?: SidebarItemKind;
}

export interface SidebarSection {
  /** Namespaced UI identity, separate from persisted fold keys. */
  key: string;
  /** Raw project viewKey for a sortable child section; null when not reorderable. */
  orderKey: string | null;
  /** Key used for ephemeral Show more/less expansion state. */
  expandKey: string | null;
  header: Header | null;
  /** Row rendered outside the reorderable sequence (folded peek or promoted overflow leader). */
  leading: SidebarRowModel | null;
  body: readonly Block[];
  more: { expanded: boolean; hiddenCount: number; testID: string } | null;
  layout: "section" | "group";
  bodySpacing?: SectionBodySpacing;
  accessibilityLabel?: string;
  testID?: string;
  leadingListTestID?: string;
}

export interface SidebarProjection {
  sections: readonly SidebarSection[];
  visibleKeys: readonly string[];
  shortcuts: SidebarShortcutModel;
  scrollTestID: string;
}

export interface HostSidebarCapabilities {
  workspaceMultiplicity: boolean;
  projectlessWorkspaces: boolean;
}

export interface SidebarProjectionInput {
  projects: SidebarProjectEntry[];
  unownedWorkspaces: SidebarWorkspacePlacement[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  groupMode: SidebarGroupMode;
  workspaceSort: SidebarSort;
  /** False when a host predates the Created and Last prompt times. */
  workspaceSortSupported: boolean;
  pinnedCollapsed: boolean;
  /** The Workspaces section is folded to its header, so none of its rows are reachable. */
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  /** Fork: a subagent workspace's parent workspace key, for nesting rows under their parent. */
  parentKeyByWorkspaceKey?: ReadonlyMap<string, string>;
  /** Fork: parent rows whose thread fold is open, so their child rows show. */
  expandedThreadKeys?: ReadonlySet<string>;
  t: TFunction;
}

export type ProjectionInput = SidebarProjectionInput & {
  selected: WorkspaceRef | null;
  /**
   * Gates cold root `/` route params out of project-mode highlighting until a workspace route or
   * Settings visit is active. Status/None preserve their existing direct selection behavior.
   */
  selectionEnabled: boolean;
  expanded: ReadonlySet<string>;
  showShortcutBadges: boolean;
  badges: ReadonlyMap<string, HostBadgeModel>;
  icons: ReadonlyMap<string, string | null>;
  pinning: ReadonlySet<string>;
  preferredServerId: string | null;
  allServerIds?: readonly string[];
  connected: ReadonlySet<string>;
  capabilities: ReadonlyMap<string, HostSidebarCapabilities>;
  hasActiveFilter: boolean;
  sidebarFilterEmpty: boolean;
  /** Fork: path hints for projects that share a name, keyed by project viewKey. */
  projectNameHints?: ReadonlyMap<string, string>;
  /** Fork: quiet projects folded into the "More" row; null when nothing folds. */
  quietFold?: { count: number; open: boolean } | null;
};
