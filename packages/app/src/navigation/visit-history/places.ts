import { markBoardPress } from "@/control-board/scene/scene-store";
import { navigateToRootPage } from "@/navigation/workspace-route-navigation";
import { returnToNeedsYou } from "@/needs-you/open";
import { buildWorkspaceStructure } from "@/projects/workspace-structure";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import type { useSessionStore } from "@/stores/session-store";
import { selectWorkspace } from "@/stores/session-store-hooks/selectors";
import { buildBoardRoute, buildProjectPageRoute } from "@/utils/host-routes";
import { memoizeOnSessionMaps } from "@/utils/memoize-on-session-maps";
import type { VisitPlace } from "./model";

type SessionState = ReturnType<typeof useSessionStore.getState>;
type Session = SessionState["sessions"][string];

/** Every project on a connected host, by the view key its page opens with. */
const selectProjectNames = memoizeOnSessionMaps<Session, SessionState, ReadonlyMap<string, string>>(
  (session) => [session.projects],
  (state) => {
    const { projects } = buildWorkspaceStructure({
      sessions: Object.entries(state.sessions).map(([serverId, session]) => ({
        serverId,
        projects: session.projects.values(),
        workspaces: [],
      })),
    });
    return new Map(projects.map((project) => [project.viewKey, project.projectName]));
  },
);

export function isPlaceOpen(state: SessionState, place: VisitPlace): boolean {
  if (place.kind === "board" || place.kind === "needs-you") return true;
  if (place.kind === "project") return selectProjectNames(state).has(place.viewKey);
  const workspace = selectWorkspace(state, place.serverId, place.workspaceId);
  return workspace !== null && !workspace.archivingAt;
}

/** A place's name and its project, read once when the list opens. */
export function describePlace(
  state: SessionState,
  place: Exclude<VisitPlace, { kind: "board" | "needs-you" }>,
): { title: string; project: string | null } {
  if (place.kind === "project") {
    return { title: selectProjectNames(state).get(place.viewKey) ?? place.viewKey, project: null };
  }
  const workspace = selectWorkspace(state, place.serverId, place.workspaceId);
  return {
    title: workspace?.title ?? workspace?.name ?? place.workspaceId,
    project: workspace?.projectCustomName ?? workspace?.projectDisplayName ?? null,
  };
}

export function openPlace(place: VisitPlace): void {
  switch (place.kind) {
    case "chat":
      navigateToWorkspace({ serverId: place.serverId, workspaceId: place.workspaceId });
      return;
    case "project":
      navigateToRootPage("project", buildProjectPageRoute(place.viewKey));
      return;
    case "board":
      markBoardPress();
      navigateToRootPage("board", buildBoardRoute());
      return;
    case "needs-you":
      returnToNeedsYou();
  }
}
