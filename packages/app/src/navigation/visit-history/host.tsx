import { useGlobalSearchParams, usePathname } from "expo-router";
import { useEffect } from "react";
import { readyAtPush } from "@/ready-at-push";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { buildBoardRoute, buildNeedsYouRoute, buildProjectPageRoute } from "@/utils/host-routes";
import { recordVisit, type VisitPlace } from "./model";
import { useVisitStore } from "./store";

const PROJECT_PAGE_PATHNAME = buildProjectPageRoute("").split("?")[0];

/** Records every place the route lands on, whatever opened it. Mounted once, at the app's root. */
export function VisitHistoryHost(): null {
  const pathname = usePathname();
  const { key } = useGlobalSearchParams<{ key?: string }>();
  const chat = useActiveWorkspaceSelection();
  const serverId = chat?.serverId ?? null;
  const workspaceId = chat?.workspaceId ?? null;
  const isBoard = pathname === buildBoardRoute();
  const isNeedsYou = pathname === buildNeedsYouRoute();
  const viewKey = pathname === PROJECT_PAGE_PATHNAME && key ? key : null;

  useEffect(() => {
    let place: VisitPlace | null = null;
    if (serverId && workspaceId) place = { kind: "chat", serverId, workspaceId };
    else if (viewKey) place = { kind: "project", viewKey };
    else if (isBoard) place = { kind: "board" };
    else if (isNeedsYou) place = { kind: "needs-you" };
    readyAtPush.whenSeen(() => useVisitStore.setState((visits) => recordVisit(visits, place)));
  }, [isBoard, isNeedsYou, serverId, viewKey, workspaceId]);

  return null;
}
