import { useEffect } from "react";
import { router, type Href } from "expo-router";
import {
  useIsStartupIndexRoute,
  useRouteLocationSelector,
  type RouteLocation,
} from "@/navigation/route-location";
import { endOpeningHold } from "@/native-splash";
import { openPluginNotification } from "@/plugins/notification-open";
import { pluginRegistry } from "@/plugins/registry";
import { readyAtPush } from "@/ready-at-push";
import { getHostRuntimeStore, useHostRegistryStatus } from "@/runtime/host-runtime";
import {
  navigateToWorkspace,
  useIsLastWorkspaceSelectionHydrated,
} from "@/stores/navigation-active-workspace-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { findNote } from "@/notes/find-note";
import { openNote } from "@/notes/open-note";
import { useSendToStore } from "@/send-to/store";
import { openForkUpdateFromPush } from "@/fork-updates/store";
import { clearSettingsSidebarVisit } from "@/navigation/settings-presentation/session";
import { createNotificationOpenRouter } from "../model";
import { createNotificationOpenSource } from "../source";

let ready = false;
const waiters = new Set<() => void>();

function navigateFromNotification(route: string): void {
  if (!route.startsWith("/settings")) {
    clearSettingsSidebarVisit();
    if (router.canDismiss()) {
      router.dismissAll();
    }
    router.replace(route as Href);
    return;
  }
  router.navigate(route as Href);
}

// A chat built at a push, when he then tapped another notification (docs/ready-at-push.md).
let isUnaskedChatInFront = false;
readyAtPush.onOpened((opening) => {
  isUnaskedChatInFront = opening === "other";
});

const notificationRouter = createNotificationOpenRouter({
  source: createNotificationOpenSource(),
  openAgent: (target) => navigateToAgent({ ...target, pin: true, latest: true }),
  pauseAgent: async ({ serverId, agentId }) => {
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) throw new Error(`No connection to ${serverId}`);
    await client.setAgentPaused(agentId, true);
  },
  openTerminal: ({ serverId, workspaceId, terminalId }) =>
    navigateToWorkspace({
      serverId,
      workspaceId,
      target: { kind: "terminal", terminalId },
    }),
  openPlugin: (target) =>
    openPluginNotification(target, {
      registry: pluginRegistry,
      openAgent: (agentTarget) => navigateToAgent({ ...agentTarget, pin: true, latest: true }),
      openWorkspace: (workspaceTarget) => navigateToWorkspace(workspaceTarget),
      openRoute: navigateFromNotification,
      isHostRegistered: (targetServerId) =>
        getHostRuntimeStore()
          .getHosts()
          .some((host) => host.serverId === targetServerId),
      focusHost: (targetServerId) => useSidebarViewStore.getState().focusHost(targetServerId),
    }),
  callHost: (serverId) => getHostRuntimeStore().callHost(serverId),
  onNoPlace: () => {
    if (isUnaskedChatInFront) router.replace("/");
  },
  onOpened: () => {
    isUnaskedChatInFront = false;
    // The new page is drawn under the launch surface first.
    requestAnimationFrame(() => requestAnimationFrame(endOpeningHold));
  },
  openRoute: (route) => {
    if (!route.startsWith("/settings")) {
      clearSettingsSidebarVisit();
    }
    router.navigate(route as Href);
  },
  resolveNote: ({ serverId, noteId }) => findNote(serverId, noteId),
  openNote,
  openSentFile: async (target) => useSendToStore.getState().tap(target),
  openForkUpdate: (target) => openForkUpdateFromPush(target.serverId),
  whenReadyToNavigate: () =>
    ready
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          waiters.add(resolve);
        }),
});

function selectHasRootNavigation(location: RouteLocation): boolean {
  return location.rootRouteKey !== null;
}

export function NotificationOpenRouter({ startupBlocked }: { startupBlocked: boolean }) {
  const hasRootNavigation = useRouteLocationSelector(selectHasRootNavigation);
  const atStartupIndex = useIsStartupIndexRoute();
  const registryStatus = useHostRegistryStatus();
  const selectionHydrated = useIsLastWorkspaceSelectionHydrated();
  // Index routes redirect during startup. Let their final leaf commit before dispatching a tap.
  const canNavigate = Boolean(
    hasRootNavigation &&
    registryStatus === "ready" &&
    selectionHydrated &&
    !startupBlocked &&
    !atStartupIndex,
  );
  useEffect(() => {
    ready = canNavigate;
    if (ready) {
      for (const resolve of waiters) resolve();
      waiters.clear();
    }
    return () => {
      ready = false;
    };
  }, [canNavigate]);
  useEffect(() => notificationRouter.start(), []);
  return null;
}
