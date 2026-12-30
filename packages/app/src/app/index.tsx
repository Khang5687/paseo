import React, { useEffect } from "react";
import { Redirect } from "expo-router";
import { useRouteLocationSelector } from "@/navigation/route-location";
import { StartupSplashScreen } from "@/screens/startup-splash-screen";
import { endOpeningHold, letHostsIn } from "@/native-splash";
import { useReadyChat } from "@/ready-at-push";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { useEarliestOnlineHostServerId, useHostRuntimeBootstrapState } from "@/app/_layout";
import {
  resolveStartupRoute,
  resolveWorkspaceSelectionStatus,
} from "@/navigation/host-runtime-bootstrap";
import { usePageToReopen } from "@/navigation/reopen-page";
import { useHostRegistryStatus, useHosts } from "@/runtime/host-runtime";
import { useHasHydratedWorkspaces, useWorkspaceExists } from "@/stores/session-store-hooks";
import {
  useIsLastWorkspaceSelectionHydrated,
  useLastWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { shouldUseDesktopDaemon } from "@/desktop/daemon/desktop-daemon";
import { useAppSettings } from "@/hooks/use-settings";

const isDesktop = shouldUseDesktopDaemon();

export default function Index() {
  const pathname = useRouteLocationSelector((location) => location.pathname);
  const bootstrapState = useHostRuntimeBootstrapState();
  const anyOnlineHostServerId = useEarliestOnlineHostServerId();
  const hosts = useHosts();
  const hostRegistryStatus = useHostRegistryStatus();
  const { settings, isLoading: isSettingsLoading } = useAppSettings();
  const workspaceSelection = useLastWorkspaceSelection();
  const isWorkspaceSelectionLoaded = useIsLastWorkspaceSelectionHydrated();
  const pageToReopen = usePageToReopen();
  const readyChat = useReadyChat();
  const workspaceSelectionServerId = workspaceSelection?.serverId ?? null;
  const workspaceSelectionWorkspaceId = workspaceSelection?.workspaceId ?? null;
  const hasHydratedWorkspaceSelectionHost = useHasHydratedWorkspaces(workspaceSelectionServerId);
  const workspaceSelectionExists = useWorkspaceExists(
    workspaceSelectionServerId,
    workspaceSelectionWorkspaceId,
  );

  const startupRoute = resolveStartupRoute({
    route: { kind: "index", pathname },
    startupBlocker: bootstrapState.startupBlocker,
    hostRegistryStatus,
    hosts,
    anyOnlineHostServerId,
    workspaceSelection,
    workspaceSelectionStatus: resolveWorkspaceSelectionStatus({
      hasHydratedWorkspaces: hasHydratedWorkspaceSelectionHost,
      workspaceExists: workspaceSelectionExists,
    }),
    isWorkspaceSelectionLoaded,
    isWaitingForHost: bootstrapState.isWaitingForHost,
    isWaitingForSetup: bootstrapState.isWaitingForSetup,
    startInBoard: isSettingsLoading ? null : settings.startInBoard,
    pageToReopen,
  });

  const isStorageRead =
    hostRegistryStatus === "ready" &&
    isWorkspaceSelectionLoaded &&
    !isSettingsLoading &&
    pageToReopen !== "reading";
  const isNothingSaved = isStorageRead && startupRoute.kind !== "redirect";
  useEffect(() => {
    if (isNothingSaved) letHostsIn();
  }, [isNothingSaved]);

  useEffect(() => {
    // This page is back, or still here, and holds the launch surface itself.
    if (!readyChat) endOpeningHold();
  }, [readyChat]);

  const splash = <StartupSplashScreen bootstrapState={isDesktop ? bootstrapState : undefined} />;
  // A push that needs him built the app without a window: the chat of the push comes first.
  const isReadyChatFirst = readyChat !== null && isStorageRead;
  const href = isReadyChatFirst
    ? buildHostAgentDetailRoute(readyChat.serverId, readyChat.agentId)
    : startupRoute.kind === "redirect" && !readyChat && startupRoute.href;
  if (href) {
    // The loading screen stays up until the target route paints; a redirect alone renders nothing.
    return (
      <>
        {splash}
        <Redirect href={href} />
      </>
    );
  }

  return splash;
}
