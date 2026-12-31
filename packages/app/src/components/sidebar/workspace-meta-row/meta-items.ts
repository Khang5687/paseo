import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import type { PrHint } from "@/git/pr-hint";
import type { SidebarChecksDisplay } from "@/components/sidebar/display-preferences/checks-display";
import type { SidebarRowItems } from "@/components/sidebar/display-preferences/row-items";
import { selectCheckSummary, type CheckSummary } from "./check-summary";
import type { WorkspaceServiceSummary } from "./service-summary";

/**
 * What ends up on the line under a workspace title, in the order it is read: what the working
 * chat waits on, where the workspace lives, what change it belongs to, whether that change is
 * passing, what it is running, when a heartbeat next wakes it, and what someone filed it under.
 * A wait leads because it explains the mark in the status slot beside it; then identity,
 * then the work, then the work's state, then the labels a person put on it.
 *
 * Labels are one item rather than one per label: they are drawn as a run of chips that shrinks
 * as a whole when the line runs out of room.
 */
export type MetaRowItem =
  | { kind: "branch"; name: string }
  | { kind: "project"; name: string }
  | { kind: "host" }
  | { kind: "changeRequest"; hint: PrHint }
  | { kind: "checks"; summary: CheckSummary; label: boolean }
  | { kind: "diff"; additions: number; deletions: number }
  | { kind: "services"; summary: WorkspaceServiceSummary }
  | { kind: "nextRun"; at: string }
  | { kind: "waiting"; title: string }
  | { kind: "steps"; completed: number; total: number }
  | { kind: "paused"; onHold: boolean }
  | { kind: "labels"; labels: readonly WorkspaceLabelDefinition[] };

/**
 * Which peers a row should draw, given what it knows and what the user left switched on.
 *
 * Kept out of the component because this — not the markup — is the part with rules in it: every
 * toggle answers for itself, so a row can end up showing checks with no change request beside
 * them, and CI resolves from the hint even when the hint itself is not drawn.
 *
 * The host is filtered upstream, where the badge map is built: a host that should show nothing
 * has no badge to hand down, so by the time a row sees one it is meant to be drawn.
 */
export function selectMetaRowItems(input: MetaRowInput): MetaRowItem[] {
  const items = selectRowItems(input);
  // Paused leads the line: it is why the chat sits still (docs/pause.md).
  return input.paused ? [{ kind: "paused", onHold: input.onHold === true }, ...items] : items;
}

interface MetaRowInput {
  currentBranch: string | null;
  projectName: string | null;
  hasHostBadge: boolean;
  prHint: PrHint | null;
  serviceSummary: WorkspaceServiceSummary | null;
  /** A scheduled heartbeat. Not a preference: it is why an idle row will start working again. */
  nextRunAt: string | null;
  /** The job the working chat waits on; "" when unnamed. Not a preference either. */
  waitingOn: string | null;
  /** How far the working chat is through its own to-do list. Status, not a preference. */
  steps?: { completed: number; total: number } | null;
  /** A chat here is paused after its turn (docs/pause.md). Status, not a preference. */
  paused?: boolean;
  /** The paused chat is a main agent on hold: the line says "On hold" instead. */
  onHold?: boolean;
  labels: readonly WorkspaceLabelDefinition[];
  visible: SidebarRowItems;
  checksDisplay: SidebarChecksDisplay;
}

function selectRowItems(input: MetaRowInput): MetaRowItem[] {
  const {
    steps = null,
    currentBranch,
    projectName,
    hasHostBadge,
    prHint,
    serviceSummary,
    nextRunAt,
    waitingOn,
    labels,
    visible,
    checksDisplay,
  } = input;
  const items: MetaRowItem[] = [];

  if (waitingOn !== null) {
    items.push({ kind: "waiting", title: waitingOn });
  }
  if (steps !== null) {
    items.push({ kind: "steps", completed: steps.completed, total: steps.total });
  }
  if (currentBranch && visible.branch) {
    items.push({ kind: "branch", name: currentBranch });
  }
  if (projectName && visible.project) {
    items.push({ kind: "project", name: projectName });
  }
  if (hasHostBadge) {
    items.push({ kind: "host" });
  }
  if (prHint && visible.changeRequest) {
    items.push({ kind: "changeRequest", hint: prHint });
  }

  // Independent of the change request, even though checks are read off one. Tying them together
  // meant the checks setting could sit on a value while nothing was drawn, which is a control that
  // lies about its own state. Showing checks without the change request beside them is the
  // stranger combination, but it is the one you asked for and it is what you get.
  if (checksDisplay !== "none") {
    const summary = selectCheckSummary(prHint);
    if (summary) {
      items.push({ kind: "checks", summary, label: checksDisplay === "iconAndText" });
    }
  }

  if (serviceSummary && visible.services) {
    items.push({ kind: "services", summary: serviceSummary });
  }

  if (nextRunAt) {
    items.push({ kind: "nextRun", at: nextRunAt });
  }

  if (labels.length > 0 && visible.labels) {
    items.push({ kind: "labels", labels });
  }

  return items;
}
