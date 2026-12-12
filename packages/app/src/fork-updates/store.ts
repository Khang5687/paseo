import { create } from "zustand";
import { getAppSettings } from "@/hooks/use-settings";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { installSavedPackage } from "@/downloads/install-package";
import { isOnUnmeteredNetwork } from "@/offline-files/network";
import { addSavedFile, type OfflineSaveResult } from "@/offline-files/saver";
import { getOfflineFile, peekOfflineFiles, removeOfflineFiles } from "@/offline-files/store";
import { getPushToken } from "@/push-notifications";
import { useSessionStore } from "@/stores/session-store";
import { withTransferProgress } from "@/stores/download-store";
import {
  macInstallAfterGithubCheck,
  nextMacStep,
  nextPhoneStep,
  phoneDownloadAfterSave,
  pickForkUpdateSource,
  type DesktopForkGithubFailure,
  type DesktopForkPrefetch,
  type ForkBuildIdentity,
  type ForkUpdateDownload,
  type ForkUpdateInstall,
  type ForkUpdatePlatform,
  type ForkUpdatePrefetch,
  type ForkUpdateSource,
} from "./model";
import { readOwnForkBuild } from "./own-build";

// Fork-only (Khang5687/paseo): the app side of the fork update feed. ForkUpdateHost drives it;
// the sidebar card and Settings › About read it. See docs/fork-updates.md.

interface ForkUpdatesState {
  own: { platform: ForkUpdatePlatform; build: ForkBuildIdentity } | null;
  source: ForkUpdateSource | null;
  download: ForkUpdateDownload;
  install: ForkUpdateInstall;
  prefetch: ForkUpdatePrefetch;
  whatsNewOpen: boolean;
}

export const useForkUpdatesStore = create<ForkUpdatesState>()(() => ({
  own: null,
  source: null,
  download: { kind: "none" },
  install: { kind: "idle" },
  prefetch: { kind: "none" },
  whatsNewOpen: false,
}));

const set = useForkUpdatesStore.setState;
const get = useForkUpdatesStore.getState;

// The build host keeps fork APKs here; any saved copy from it is an update download.
const FORK_APK_PATTERN = /\/\.paseo-fork-build\/[^/]+\/Paseo-android-arm64\.apk$/;

export async function loadOwnForkBuild(): Promise<void> {
  const own = await readOwnForkBuild().catch(() => null);
  set({ own });
}

/**
 * Asks every connected host with the fork feed; the first with a feed is the update's source. A
 * Mac that reaches no such host asks its desktop app, which reads the GitHub feed when its build
 * names one (any fork Mac but the owner's).
 */
export async function refreshForkUpdates(): Promise<void> {
  const own = get().own;
  if (!own) return;
  const sessions = Object.entries(useSessionStore.getState().sessions).filter(
    ([, session]) => session.client?.isConnected && session.serverInfo?.features?.forkUpdates,
  );
  const answers = await Promise.all(
    sessions.map(async ([serverId, session]) => {
      const pushToken =
        own.platform === "android" ? await getPushToken(serverId).catch(() => null) : null;
      const status = await session.client
        ?.getForkUpdateStatus({
          platform: own.platform,
          sha: own.build.sha,
          ...(pushToken ? { pushToken } : {}),
        })
        .catch(() => null);
      return status ? { serverId, status } : null;
    }),
  );
  let source = pickForkUpdateSource(answers.filter((answer) => answer !== null));
  if (!source && own.platform === "mac") source = await readGithubSource();
  set({ source });
  if (own.platform === "android") await syncPhoneDownload({ asked: false });
  if (own.platform === "mac") await syncMacPrefetch({ retry: false });
}

/** What the desktop app's GitHub mode answers (packages/desktop fork-github-update.ts). */
interface DesktopForkGithubStatus {
  status: ForkUpdatesStatus;
  failed: DesktopForkGithubFailure | null;
}

/** Null in script mode (the owner's Mac) and from a desktop app without GitHub mode. */
async function readGithubSource(): Promise<ForkUpdateSource | null> {
  const answer = await invokeDesktopCommand<DesktopForkGithubStatus | null>(
    "get_fork_github_status",
  ).catch(() => null);
  if (!answer) return null;
  set({
    install: macInstallAfterGithubCheck({
      failed: answer.failed,
      newestSha: answer.status.newest?.sha ?? null,
      current: get().install,
    }),
  });
  return { serverId: null, status: answer.status };
}

/**
 * Keeps the phone's copy of the newest APK and removes copies of builds it no longer needs. When
 * `asked` (a tap) it downloads on any network. By itself it downloads only with automatic
 * downloads on, only on Wi-Fi, and never again after this build's download failed.
 */
export async function syncPhoneDownload(input: { asked: boolean }): Promise<void> {
  const target = phoneDownloadTarget(get().source);
  await removeStaleApks(target?.apkPath ?? null);
  if (!target) {
    set({ download: { kind: "none" } });
    return;
  }
  const { serverId, apkPath } = target;
  const previous = get().download;
  if (previous.kind === "downloading") return;
  const saved = await getOfflineFile(serverId, apkPath);
  const step = nextPhoneStep({
    savedBytes: saved?.size ?? null,
    expectedBytes: target.bytes,
    onUnmeteredNetwork: await isOnUnmeteredNetwork().catch(() => false),
    asked: input.asked,
    autoDownload: await readAutoDownload(),
    failedBefore: previous.kind === "failed" && previous.path === apkPath,
  });
  if (step === "keepFailed") return;
  if (step === "ready") {
    set({ download: { kind: "ready" } });
    return;
  }
  if (step === "waitWifi" || step === "waitTap") {
    set({ download: { kind: step === "waitWifi" ? "waitingWifi" : "waitingTap" } });
    return;
  }
  set({ download: { kind: "downloading", percent: 0 } });
  const save = (onProgress?: (received: number, total: number) => void) =>
    addSavedFile({
      serverId,
      path: apkPath,
      onProgress: (received, total) => {
        onProgress?.(received, total);
        const percent = total > 0 ? Math.round((received / total) * 100) : 0;
        const current = get().download;
        if (current.kind === "downloading" && current.percent === percent) return;
        set({ download: { kind: "downloading", percent } });
      },
    });
  // Asked for: the download bar shows it too. By itself: only the card does.
  const fileName = apkPath.slice(apkPath.lastIndexOf("/") + 1);
  const result = input.asked
    ? await withTransferProgress({ serverId, scopeId: serverId, fileName }, save)
    : await save();
  finishPhoneDownload(result, apkPath);
}

/** The APK to download, when the source offers one. A phone's source is always a host. */
function phoneDownloadTarget(
  source: ForkUpdateSource | null,
): { serverId: string; apkPath: string; bytes: number | null } | null {
  const newest = source?.status.newest;
  if (!source?.serverId || !newest?.path || !source.status.updateAvailable) return null;
  return { serverId: source.serverId, apkPath: newest.path, bytes: newest.bytes };
}

/** Only the console gets the raw error; the card and the Update row say "Download failed". */
function finishPhoneDownload(result: OfflineSaveResult, path: string): void {
  if (result.status === "failed") console.warn("[fork-updates] APK download failed", result.error);
  set({ download: phoneDownloadAfterSave(result, path) });
}

/** The Settings switch "Download updates automatically"; off until the owner turns it on. */
async function readAutoDownload(): Promise<boolean> {
  return getAppSettings()
    .then((settings) => settings.forkUpdatesAutoDownload)
    .catch(() => false);
}

async function removeStaleApks(keepPath: string | null): Promise<void> {
  const stale = (peekOfflineFiles() ?? []).filter(
    (entry) => FORK_APK_PATTERN.test(entry.path) && entry.path !== keepPath,
  );
  if (stale.length === 0) return;
  await removeOfflineFiles(stale.map((entry) => ({ serverId: entry.serverId, path: entry.path })));
}

/**
 * The Update button, and a tap on the "Paseo update ready" push. The phone opens Android's
 * installer, downloading first when it has no copy; the Mac runs its install script.
 */
export async function startForkUpdate(): Promise<void> {
  const own = get().own;
  if (own?.platform === "mac") {
    await restartForForkUpdate();
    return;
  }
  if (get().download.kind !== "ready") await syncPhoneDownload({ asked: true });
  const source = get().source;
  const path = source?.status.newest?.path;
  if (!source?.serverId || !path || get().download.kind !== "ready") return;
  const file = await getOfflineFile(source.serverId, path);
  if (!file) {
    set({ download: { kind: "none" } });
    return;
  }
  await installSavedPackage(file).catch((error: unknown) => {
    console.warn("[fork-updates] APK install did not start", error);
    set({ download: { kind: "failed", path, failure: { kind: "error" } } });
  });
}

interface DesktopForkUpdateRun {
  status: "idle" | "running" | "failed";
  message?: string;
  logPath?: string;
}

const INSTALL_POLL_MS = 3_000;

/**
 * Restart through the desktop app: fork-update.sh --install on the owner's Mac, the download and
 * swap in GitHub mode. A run that works restarts this window.
 */
async function restartForForkUpdate(): Promise<void> {
  // A rolled-back build is not offered again; a newer one clears it.
  const kind = get().install.kind;
  if (kind === "running" || kind === "rolledBack") return;
  set({ install: { kind: "running" } });
  // A Restart that stops shows its card even when an earlier stop was closed.
  const startedAt = new Date().toISOString();
  try {
    let run = await invokeDesktopCommand<DesktopForkUpdateRun>("install_fork_update");
    // A run that works quits this window; one that stops early says why.
    while (run.status === "running") {
      await new Promise((resolve) => setTimeout(resolve, INSTALL_POLL_MS));
      run = await invokeDesktopCommand<DesktopForkUpdateRun>("get_fork_update_state");
    }
    set({
      install:
        run.status === "failed"
          ? { kind: "failed", message: run.message ?? "", logPath: run.logPath, startedAt }
          : { kind: "idle" },
    });
  } catch (error) {
    set({
      install: {
        kind: "failed",
        message: error instanceof Error ? error.message : String(error),
        startedAt,
      },
    });
  }
}

const PREFETCH_POLL_MS = 5_000;
// On battery the download waits for the charger; the card only has to notice it started.
const CHARGER_POLL_MS = 30_000;
let prefetchPolling = false;

/**
 * Keeps the Mac's ready copy of the newest build: starts the background download (fork-update.sh
 * --prefetch) once per build when automatic downloads are on, or on Retry, and follows it until
 * it ends. On battery the desktop app holds it until the charger goes in. Off, Restart fetches
 * and tests the build itself.
 */
export async function syncMacPrefetch(input: { retry: boolean }): Promise<void> {
  const status = get().source?.status;
  if (!status || get().install.kind === "rolledBack") {
    set({ prefetch: { kind: "none" } });
    return;
  }
  try {
    set({ prefetch: await checkMacPrefetch(status, input.retry) });
    if (followsPrefetch(get().prefetch)) void followMacPrefetch();
  } catch (error) {
    set({
      prefetch: { kind: "failed", message: error instanceof Error ? error.message : String(error) },
    });
  }
}

/** Asks the desktop app how the download goes, and starts it when the feed's newest needs one. */
async function checkMacPrefetch(
  status: ForkUpdatesStatus,
  retry: boolean,
): Promise<ForkUpdatePrefetch> {
  const autoDownload = await readAutoDownload();
  let desktop = await invokeDesktopCommand<DesktopForkPrefetch>("get_fork_prefetch_state");
  let step = nextMacStep({ status, desktop, retry, autoDownload });
  if (step.start && status.newest) {
    desktop = await invokeDesktopCommand<DesktopForkPrefetch>("prefetch_fork_update", {
      buildId: status.newest.id,
    });
    step = nextMacStep({ status, desktop, retry: false, autoDownload });
  }
  return step.prefetch;
}

async function followMacPrefetch(): Promise<void> {
  if (prefetchPolling) return;
  prefetchPolling = true;
  try {
    while (followsPrefetch(get().prefetch)) {
      const wait = get().prefetch.kind === "waitingCharger" ? CHARGER_POLL_MS : PREFETCH_POLL_MS;
      await new Promise((resolve) => setTimeout(resolve, wait));
      const status = get().source?.status;
      if (!status) return;
      // A download of an older build that ends starts the newest one.
      set({ prefetch: await checkMacPrefetch(status, false) });
    }
  } catch (error) {
    set({
      prefetch: { kind: "failed", message: error instanceof Error ? error.message : String(error) },
    });
  } finally {
    prefetchPolling = false;
  }
}

function followsPrefetch(prefetch: ForkUpdatePrefetch): boolean {
  return prefetch.kind === "downloading" || prefetch.kind === "waitingCharger";
}

/** Try again after a failed download: the phone's APK, or the Mac's background download. */
export async function retryForkDownload(): Promise<void> {
  if (get().own?.platform === "mac") {
    await syncMacPrefetch({ retry: true });
    return;
  }
  await syncPhoneDownload({ asked: true });
}

/** The automatic-download switch changed: start, or stop waiting for Wi-Fi, without a refresh. */
export async function applyForkAutoDownload(): Promise<void> {
  const platform = get().own?.platform;
  if (platform === "mac") await syncMacPrefetch({ retry: false });
  if (platform === "android") await syncPhoneDownload({ asked: false });
}

export function openForkWhatsNew(): void {
  set({ whatsNewOpen: true });
}

export function closeForkWhatsNew(): void {
  set({ whatsNewOpen: false });
}

const HOST_WAIT_MS = 15_000;
const HOST_POLL_MS = 250;

/**
 * A tap on "Paseo update ready". It can wake the app from closed, so wait for this app's build
 * and the host's connection, ask the host again, then update.
 */
export async function openForkUpdateFromPush(serverId: string): Promise<void> {
  if (!get().own) await loadOwnForkBuild();
  const deadline = Date.now() + HOST_WAIT_MS;
  while (!useSessionStore.getState().sessions[serverId]?.client?.isConnected) {
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, HOST_POLL_MS));
  }
  await refreshForkUpdates();
  if (get().source?.status.updateAvailable) await startForkUpdate();
}
