import React, { useEffect } from "react";
import { Redirect } from "expo-router";
import { useRouteLocationSelector } from "@/navigation/route-location";
import { StartupSplashScreen } from "@/screens/startup-splash-screen";
import { letHostsIn } from "@/native-splash";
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

  const splash = <StartupSplashScreen bootstrapState={isDesktop ? bootstrapState : undefined} />;
  if (startupRoute.kind === "redirect") {
    // The loading screen stays up until the target route paints; a redirect alone renders nothing.
    return (
      <>
        {splash}
        <Redirect href={startupRoute.href} />
      </>
    );
  }

  return splash;
}
