import type { NetworkState } from "expo-network";
import type { AppState } from "react-native";
import type { ActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import type {
  DaemonStartCondition,
  DaemonStartResult,
  StartDaemonIfEnabledInput,
} from "@/runtime/daemon-start-service";
import type { Href } from "expo-router";
import {
  buildBoardRoute,
  buildHostRootRoute,
  buildHostWorkspaceRoute,
  buildNeedsYouRoute,
  buildNewWorkspaceRoute,
} from "@/utils/host-routes";
import type { ReopenPage } from "@/navigation/reopen-page";

export interface HostRuntimeBootstrapStore {
  boot: () => Promise<void>;
}

export interface HostRuntimeBootstrapDaemonStartService {
  startIfEnabled: (input: StartDaemonIfEnabledInput) => Promise<DaemonStartResult>;
}

export interface StartHostRuntimeBootstrapInput {
  store: HostRuntimeBootstrapStore;
  daemonStartService: HostRuntimeBootstrapDaemonStartService;
  shouldStartDaemon: DaemonStartCondition;
}

/**
 * Starts every source that can add a host at launch: the registry boot with its connection probes,
 * and the managed daemon. Settles once none of them can still add one.
 */
export async function startHostRuntimeBootstrap(
  input: StartHostRuntimeBootstrapInput,
): Promise<void> {
  const registryReady = input.store.boot();
  const daemonStart = input.daemonStartService.startIfEnabled({
    shouldStart: async () => {
      await registryReady;
      return typeof input.shouldStartDaemon === "boolean"
        ? input.shouldStartDaemon
        : input.shouldStartDaemon();
    },
  });
  await Promise.allSettled([registryReady, daemonStart]);
}

const WELCOME_ROUTE: Href = "/welcome";

export type StartupBlocker =
  | { kind: "none" }
  | { kind: "managed-daemon-starting" }
  | { kind: "managed-daemon-error"; message: string };

export interface ResolveStartupBlockerInput {
  isDesktopRuntime: boolean;
  anyOnlineHostServerId: string | null;
  daemonStartIsRunning: boolean;
  daemonStartError: string | null;
}

export function resolveStartupBlocker(input: ResolveStartupBlockerInput): StartupBlocker {
  if (!input.isDesktopRuntime) {
    return { kind: "none" };
  }

  if (input.anyOnlineHostServerId) {
    return { kind: "none" };
  }

  if (input.daemonStartError) {
    return { kind: "managed-daemon-error", message: input.daemonStartError };
  }

  if (input.daemonStartIsRunning) {
    return { kind: "managed-daemon-starting" };
  }

  return { kind: "none" };
}

export function resolveStartupNavigationReady(input: { startupBlocker: StartupBlocker }): boolean {
  return input.startupBlocker.kind !== "managed-daemon-starting";
}

export type StartupRegistryStatus = "loading" | "ready";

export interface IndexStartupRouteTarget {
  kind: "index";
  pathname: string;
}

export interface HostStartupRouteTarget {
  kind: "host";
  serverId: string | null;
}

export type StartupRouteTarget = IndexStartupRouteTarget | HostStartupRouteTarget;

interface ResolveStartupRouteBaseInput {
  startupBlocker: StartupBlocker;
  hostRegistryStatus: StartupRegistryStatus;
  hosts: readonly { serverId: string }[];
  /** A startup host source can still add a host; see `startHostRuntimeBootstrap`. */
  isWaitingForHost: boolean;
}

export interface ResolveIndexStartupRouteInput extends ResolveStartupRouteBaseInput {
  route: IndexStartupRouteTarget;
  anyOnlineHostServerId: string | null;
  workspaceSelection: ActiveWorkspaceSelection | null;
  workspaceSelectionStatus: WorkspaceSelectionStatus;
  isWorkspaceSelectionLoaded: boolean;
  /** Setup may still open over the empty home; see `useIsSetupDecisionPending`. */
  isWaitingForSetup: boolean;
  /** This device's "Start in board mode" (docs/control-board.md); null while settings load. */
  startInBoard: boolean | null;
  /** The page he left the app on a short while ago; "reading" until storage answers. */
  pageToReopen: ReopenPage | null | "reading";
}

export interface ResolveHostStartupRouteInput extends ResolveStartupRouteBaseInput {
  route: HostStartupRouteTarget;
  /** This route already showed its host, so a host that is gone now was removed on this device. */
  hostWasKnown: boolean;
}

export type ResolveStartupRouteInput = ResolveIndexStartupRouteInput | ResolveHostStartupRouteInput;

export type StartupRouteDecision =
  | { kind: "render" }
  | { kind: "splash" }
  /** The link names a computer this device does not have; the page says so. */
  | { kind: "unknownHost" }
  | { kind: "redirect"; href: Href };

export type WorkspaceSelectionStatus = "unknown" | "exists" | "missing";

function shouldRestoreWorkspaceSelection(input: {
  workspaceSelection: ActiveWorkspaceSelection | null;
  workspaceSelectionStatus: WorkspaceSelectionStatus;
}): input is {
  workspaceSelection: ActiveWorkspaceSelection;
  workspaceSelectionStatus: Exclude<WorkspaceSelectionStatus, "missing">;
} {
  return input.workspaceSelection !== null && input.workspaceSelectionStatus !== "missing";
}

export function resolveWorkspaceSelectionStatus(input: {
  hasHydratedWorkspaces: boolean;
  workspaceExists: boolean;
}): WorkspaceSelectionStatus {
  if (input.workspaceExists) {
    return "exists";
  }
  return input.hasHydratedWorkspaces ? "missing" : "unknown";
}

export function resolveHostIndexRoute(input: {
  serverId: string;
  workspaceSelection: ActiveWorkspaceSelection | null;
  workspaceSelectionStatus: WorkspaceSelectionStatus;
}): Href {
  if (
    input.workspaceSelection?.serverId === input.serverId &&
    shouldRestoreWorkspaceSelection(input)
  ) {
    return buildHostWorkspaceRoute(input.serverId, input.workspaceSelection.workspaceId);
  }
  return buildNewWorkspaceRoute({ serverId: input.serverId });
}

function isIndexPathname(pathname: string) {
  return pathname === "/" || pathname === "";
}

function hostExists(hosts: readonly { serverId: string }[], serverId: string | null): boolean {
  if (!serverId) {
    return false;
  }
  return hosts.some((host) => host.serverId === serverId);
}

function resolveReadyIndexStartupRoute(input: ResolveIndexStartupRouteInput): StartupRouteDecision {
  if (!isIndexPathname(input.route.pathname)) {
    return { kind: "render" };
  }

  if (
    !input.isWorkspaceSelectionLoaded ||
    input.startInBoard === null ||
    input.pageToReopen === "reading"
  ) {
    return { kind: "splash" };
  }

  // The board and Needs you are app-wide routes, not host leaves, so they may open straight
  // from the root. They need a host to read from; without one, startup goes on as usual.
  const page = input.startInBoard ? "board" : input.pageToReopen;
  if (page && input.hosts.length > 0) {
    return { kind: "redirect", href: page === "board" ? buildBoardRoute() : buildNeedsYouRoute() };
  }

  if (
    shouldRestoreWorkspaceSelection(input) &&
    hostExists(input.hosts, input.workspaceSelection.serverId)
  ) {
    // Native cold launch must enter the host boundary first. The host index
    // owns workspace restore after its local dynamic params exist.
    return {
      kind: "redirect",
      href: buildHostRootRoute(input.workspaceSelection.serverId),
    };
  }

  // Without a workspace to restore, startup lands on the empty home. A new user's setup opens
  // over it, so hold the splash until that is known instead of flashing the home first.
  if (input.isWaitingForSetup) {
    return { kind: "splash" };
  }

  if (input.anyOnlineHostServerId) {
    return { kind: "redirect", href: buildHostRootRoute(input.anyOnlineHostServerId) };
  }

  const savedHostServerId = input.hosts[0]?.serverId ?? null;
  if (savedHostServerId) {
    return { kind: "redirect", href: buildHostRootRoute(savedHostServerId) };
  }

  if (input.isWaitingForHost) {
    return { kind: "splash" };
  }

  return { kind: "redirect", href: WELCOME_ROUTE };
}

function resolveReadyHostStartupRoute(input: ResolveHostStartupRouteInput): StartupRouteDecision {
  if (hostExists(input.hosts, input.route.serverId)) {
    return { kind: "render" };
  }

  // A fresh browser has an empty saved registry: the host this link names (often the one serving
  // the page) arrives from the startup probe after the registry is ready. Keep the route until then.
  if (input.isWaitingForHost) {
    return { kind: "render" };
  }

  const fallbackServerId = input.hosts[0]?.serverId ?? null;
  if (fallbackServerId) {
    if (!input.hostWasKnown) return { kind: "unknownHost" };
    return { kind: "redirect", href: buildNewWorkspaceRoute({ serverId: fallbackServerId }) };
  }

  return { kind: "redirect", href: WELCOME_ROUTE };
}

function isHostStartupRouteInput(
  input: ResolveStartupRouteInput,
): input is ResolveHostStartupRouteInput {
  return input.route.kind === "host";
}

export function resolveStartupRoute(input: ResolveStartupRouteInput): StartupRouteDecision {
  if (isHostStartupRouteInput(input)) {
    if (input.startupBlocker.kind !== "none" || input.hostRegistryStatus === "loading") {
      return { kind: "render" };
    }
    return resolveReadyHostStartupRoute(input);
  }

  if (input.startupBlocker.kind !== "none") {
    return { kind: "splash" };
  }

  if (input.hostRegistryStatus === "loading") {
    return { kind: "splash" };
  }

  return resolveReadyIndexStartupRoute(input);
}

export function bindHostRuntimeAppState(
  store: { setAppVisible: (visible: boolean) => void },
  appState: Pick<typeof AppState, "currentState" | "addEventListener">,
): () => void {
  const subscription = appState.addEventListener("change", (state) => {
    store.setAppVisible(state === "active");
  });
  store.setAppVisible(appState.currentState === "active");
  return () => subscription.remove();
}

/** Tries the hosts at once when the device is on a network again, or on another one. */
export function bindHostRuntimeNetwork(
  store: { networkChanged: () => void },
  onNetworkState: (listener: (state: NetworkState) => void) => { remove: () => void },
): () => void {
  let network: string | null = null;
  const subscription = onNetworkState(({ isConnected, type }) => {
    const next = isConnected ? String(type) : null;
    // Android repeats the state whenever the signal changes a little.
    if (next !== null && next !== network) store.networkChanged();
    network = next;
  });
  return () => subscription.remove();
}
