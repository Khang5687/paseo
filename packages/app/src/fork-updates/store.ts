import { create } from "zustand";
import { getAppSettings } from "@/hooks/use-settings";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { installPackageUri, installSavedPackage } from "@/downloads/install-package";
import { i18n } from "@/i18n/i18next";
import { isOnUnmeteredNetwork } from "@/offline-files/network";
import { addSavedFile, type OfflineSaveResult } from "@/offline-files/saver";
import { getOfflineFile, peekOfflineFiles, removeOfflineFiles } from "@/offline-files/store";
import { getPushToken } from "@/push-notifications";
import { useSessionStore } from "@/stores/session-store";
import {
  forkDownloadProgress,
  macInstallAfterGithubCheck,
  nextMacStep,
  nextPhoneStep,
  phoneDownloadAfterSave,
  phoneDownloadFromSystem,
  pickForkUpdateSource,
  type PhoneStep,
  type DesktopForkGithubFailure,
  type DesktopForkPrefetch,
  type ForkBuildIdentity,
  type ForkUpdateDownload,
  type ForkUpdateInstall,
  type ForkUpdatePlatform,
  type ForkUpdatePrefetch,
  type ForkUpdateSource,
} from "./model";
import { describeIosUpdate, fetchIosRelease, type IosBuild, type IosRelease } from "./ios-update";
import { readOwnForkBuild } from "./own-build";
import { apkDownloader } from "../../modules/paseo-apk-download";

// Fork-only (Khang5687/paseo): the app side of the fork update feed. ForkUpdateHost drives it;
// the sidebar card and Settings › About read it. See docs/fork-updates.md.

interface ForkUpdatesState {
  own: { platform: ForkUpdatePlatform; build: ForkBuildIdentity } | null;
  /** True once loadOwnForkBuild answered, so `own: null` means "no fork build", not "not asked yet". */
  ownLoaded: boolean;
  source: ForkUpdateSource | null;
  /** The last good answers `source` is made from on an iPhone or iPad. */
  iosNews: IosNews;
  download: ForkUpdateDownload;
  install: ForkUpdateInstall;
  prefetch: ForkUpdatePrefetch;
  whatsNewOpen: boolean;
}

interface IosNews {
  release: IosRelease | null;
  hostBuilds: ForkUpdatesStatus["builds"];
}

export const useForkUpdatesStore = create<ForkUpdatesState>()(() => ({
  own: null,
  ownLoaded: false,
  source: null,
  iosNews: { release: null, hostBuilds: [] },
  download: { kind: "none" },
  install: { kind: "idle" },
  prefetch: { kind: "none" },
  whatsNewOpen: false,
}));

const set = useForkUpdatesStore.setState;
const get = useForkUpdatesStore.getState;

// The build host keeps fork APKs here; any saved copy from it is an update download.
const FORK_APK_PATTERN = /\/\.paseo-fork-build\/[^/]+\/Paseo-android-arm64\.apk$/;
// The GitHub release the build host uploads APKs to (scripts/fork-android-publish.mjs); any
// system download from it is an update download.
const GITHUB_APK_URL_PART = "/releases/download/android-updates/";
// How often the card reads a system download's progress while the app is on screen.
const SYSTEM_POLL_MS = 1_000;

export async function loadOwnForkBuild(): Promise<void> {
  const own = await readOwnForkBuild().catch(() => null);
  set({ own, ownLoaded: true });
}

/**
 * Upstream's own desktop updater (Release channel, Automatic updates, Check for updates, its
 * sidebar card) reads an app-update.yml that fork builds do not have, so every check fails. It
 * runs only once this app knows it is no fork build; fork builds update through this store.
 */
export function useStockDesktopUpdaterAllowed(): boolean {
  return useForkUpdatesStore(stockDesktopUpdaterAllowed);
}

export function stockDesktopUpdaterAllowed(
  state: Pick<ForkUpdatesState, "own" | "ownLoaded">,
): boolean {
  return state.ownLoaded && state.own === null;
}

/**
 * Asks every connected host with the fork feed; the first with a feed is the update's source. A
 * Mac that reaches no such host asks its desktop app, which reads the GitHub feed when its build
 * names one (any fork Mac but the owner's). An iPhone or iPad asks GitHub.
 */
export async function refreshForkUpdates(): Promise<void> {
  const own = get().own;
  if (!own) return;
  if (own.platform === "ios") {
    await refreshIosUpdate(own.build);
    return;
  }
  let source = await askHosts(own.platform, own.build.sha);
  if (!source && own.platform === "mac") source = await readGithubSource();
  // While the build host is away, another host (a Mac without builds) still answers "no feed".
  // That is no news: the last answer stands, and with it the card and Android's download.
  if (!source && own.platform === "android") return;
  set({ source });
  if (own.platform === "android") await syncPhoneDownload({ asked: false });
  if (own.platform === "mac") await syncMacPrefetch({ retry: false });
}

/** The first connected host with a feed, or null. */
async function askHosts(
  platform: ForkUpdatePlatform,
  sha: string,
): Promise<ForkUpdateSource | null> {
  const sessions = Object.entries(useSessionStore.getState().sessions).filter(
    ([, session]) => session.client?.isConnected && session.serverInfo?.features?.forkUpdates,
  );
  const answers = await Promise.all(
    sessions.map(async ([serverId, session]) => {
      const pushToken =
        platform === "android" ? await getPushToken(serverId).catch(() => null) : null;
      const status = await session.client
        ?.getForkUpdateStatus({
          // Hosts know only the other two. An iOS app reads just the builds, the same for both.
          platform: platform === "ios" ? "android" : platform,
          sha,
          ...(pushToken ? { pushToken } : {}),
        })
        .catch(() => null);
      return status ? { serverId, status } : null;
    }),
  );
  return pickForkUpdateSource(answers.filter((answer) => answer !== null));
}

/**
 * GitHub says whether an update is out, because BariStore offers what is there: a host's feed has
 * the build some minutes earlier. The host only adds the changes, and the card does not wait for it.
 */
async function refreshIosUpdate({ id, sha, builtAt }: ForkBuildIdentity): Promise<void> {
  if (id === null || builtAt === null) return;
  const own = { id, sha, builtAt };
  const host = askHosts("ios", sha);
  const release = await fetchIosRelease();
  if (release) noteIosNews(own, { release });
  const answer = await host;
  if (answer) noteIosNews(own, { hostBuilds: answer.status.builds });
}

/** GitHub can serve the old source for some minutes after an upload, so an older one is no news. */
function noteIosNews(own: IosBuild, news: Partial<IosNews>): void {
  const heard = get().iosNews;
  const outdated = news.release && heard.release && news.release.id < heard.release.id;
  const iosNews = outdated ? heard : { ...heard, ...news };
  const source = iosNews.release
    ? describeIosUpdate(own, iosNews.release, iosNews.hostBuilds)
    : null;
  set({ iosNews, source });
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
 *
 * A build the host uploaded to GitHub (`newest.url`) downloads through Android's DownloadManager,
 * which keeps going while the app is in the background or closed and never touches the JS
 * thread. Without a URL (the upload failed, or an older host) the APK comes over the daemon
 * connection into Saved.
 */
export async function syncPhoneDownload(input: { asked: boolean }): Promise<void> {
  // A tap on Download now undoes Cancel.
  if (input.asked) cancelledPath = null;
  // Until a host names the newest build, any APK here may be the one it is about to name.
  if (!get().source?.status.newest) return;
  const target = phoneDownloadTarget(get().source);
  await keepOnlyApk(target);
  if (!target) {
    set({ download: { kind: "none" } });
    return;
  }
  // A daemon-path download of an older build cannot be stopped; it finishes unseen, and the newer
  // build goes on now instead of after it.
  const hostReplaced = hostDownloadPath !== null && hostDownloadPath !== target.apkPath;
  if (get().download.kind === "downloading" && !hostReplaced) return;
  // A system download outlives the app: one started before a restart is still running or done.
  const system = await readSystemDownload(target);
  if (system && system.kind !== "failed" && !(input.asked && system.kind === "waitingWifi")) {
    await followSystemDownload(target);
    return;
  }
  const step = await choosePhoneStep(target, input.asked, system?.kind === "failed");
  if (step !== "download") {
    set({ download: phoneDownloadForStep(step, system) });
    return;
  }
  const url = apkDownloader ? target.url : null;
  set({
    download: forkDownloadProgress({ received: 0, total: target.bytes ?? 0, cancellable: !!url }),
  });
  await (url
    ? downloadWithSystem(target, url, input.asked)
    : downloadFromHost(target, input.asked));
}

// The APK whose download the owner cancelled: it waits for Download now, even with automatic
// downloads on. Kept for this run of the app only.
let cancelledPath: string | null = null;

/**
 * Cancel on the card: removes the DownloadManager download (and its partial file). The card goes
 * back to Download now. A download over the daemon connection cannot be stopped and has no Cancel.
 */
export async function cancelForkDownload(): Promise<void> {
  const target = phoneDownloadTarget(get().source);
  if (!target?.url || !apkDownloader) return;
  cancelledPath = target.apkPath;
  set({ download: { kind: "waitingTap" } });
  await apkDownloader.removeExcept(null, target.url).catch(warnApkRemovalFailed);
}

/** A failed removal leaves installers on the phone; the console is the only place that says why. */
function warnApkRemovalFailed(error: unknown): void {
  console.warn("[fork-updates] Removing old APK downloads failed", error);
}

async function choosePhoneStep(target: PhoneDownloadTarget, asked: boolean, systemFailed: boolean) {
  const previous = get().download;
  const saved = await getOfflineFile(target.serverId, target.apkPath);
  return nextPhoneStep({
    savedBytes: saved?.size ?? null,
    expectedBytes: target.bytes,
    onUnmeteredNetwork: await isOnUnmeteredNetwork().catch(() => false),
    asked,
    autoDownload: await readAutoDownload(),
    failedBefore: (previous.kind === "failed" && previous.path === target.apkPath) || systemFailed,
    cancelled: cancelledPath === target.apkPath,
  });
}

/** What the card shows for a step that does not download; a kept failure keeps its reason. */
function phoneDownloadForStep(
  step: Exclude<PhoneStep, "download">,
  system: ForkUpdateDownload | null,
): ForkUpdateDownload {
  switch (step) {
    case "keepFailed":
      return system ?? get().download;
    case "ready":
      return { kind: "ready" };
    case "waitWifi":
      return { kind: "waitingWifi" };
    case "waitTap":
      return { kind: "waitingTap" };
  }
}

async function downloadWithSystem(target: PhoneDownloadTarget, url: string, asked: boolean) {
  try {
    const title = i18n.t("forkUpdates.systemDownloadTitle");
    await apkDownloader?.start(url, apkFileName(target), title, asked);
  } catch (error) {
    console.warn("[fork-updates] APK download did not start", error);
    set({ download: { kind: "failed", path: target.apkPath, failure: { kind: "error" } } });
    return;
  }
  await followSystemDownload(target);
}

// The host APK the running daemon-path download saves; null when none runs.
let hostDownloadPath: string | null = null;

/** The APK over the daemon connection into Saved, for a build with no GitHub copy. */
async function downloadFromHost(target: PhoneDownloadTarget, asked: boolean) {
  const { serverId, apkPath } = target;
  const stillNewest = () => phoneDownloadTarget(get().source)?.apkPath === apkPath;
  hostDownloadPath = apkPath;
  // Try again right after the connection dropped fails at once ("Transport not connected");
  // give the app its reconnect first.
  if (asked) await waitForHost(serverId);
  let result: OfflineSaveResult;
  try {
    // Only the card, the ☰ ring and the Update row show it; the download bar is for files.
    result = await addSavedFile({
      serverId,
      path: apkPath,
      onProgress: (received, total) => {
        // A newer build replaced this one: its card belongs to that build now.
        if (!stillNewest()) return;
        showProgress(forkDownloadProgress({ received, total, cancellable: false }));
      },
    });
  } finally {
    if (hostDownloadPath === apkPath) hostDownloadPath = null;
  }
  if (stillNewest()) {
    finishPhoneDownload(result, apkPath);
    return;
  }
  // The copy of a replaced build only takes space.
  await removeStaleApks(phoneDownloadTarget(get().source)?.apkPath ?? null);
}

interface PhoneDownloadTarget {
  serverId: string;
  /** The APK on the host. */
  apkPath: string;
  /** The same APK on GitHub, when the host uploaded it. */
  url: string | null;
  bytes: number | null;
}

/** The APK to download, when the source offers one. A phone's source is always a host. */
function phoneDownloadTarget(source: ForkUpdateSource | null): PhoneDownloadTarget | null {
  const newest = source?.status.newest;
  if (!source?.serverId || !newest?.path || !source.status.updateAvailable) return null;
  return {
    serverId: source.serverId,
    apkPath: newest.path,
    url: newest.url ?? null,
    bytes: newest.bytes,
  };
}

/** The GitHub asset's name, so each build's download has a file of its own. */
function apkFileName(target: PhoneDownloadTarget): string {
  const url = target.url ?? target.apkPath;
  return url.slice(url.lastIndexOf("/") + 1);
}

/** What Android's DownloadManager has for the target's GitHub copy; null when it has nothing. */
async function readSystemDownload(target: PhoneDownloadTarget): Promise<ForkUpdateDownload | null> {
  if (!target.url || !apkDownloader) return null;
  const status = await apkDownloader.status(target.url).catch(() => null);
  if (!status) return null;
  return phoneDownloadFromSystem(status, { path: target.apkPath, expectedBytes: target.bytes });
}

let following: { url: string; done: Promise<void> } | null = null;

/**
 * Shows a system download's progress until it ends. The download itself runs in Android's
 * download process; this only reads it once a second while the app is on screen, and picks up
 * again on resume or relaunch. One reader per download, however many taps and refreshes ask.
 */
function followSystemDownload(target: PhoneDownloadTarget): Promise<void> {
  const url = target.url;
  if (!url) return Promise.resolve();
  if (following?.url === url) return following.done;
  const entry = { url, done: Promise.resolve() };
  entry.done = readUntilDone(target, url).finally(() => {
    if (following === entry) following = null;
  });
  following = entry;
  return entry.done;
}

async function readUntilDone(target: PhoneDownloadTarget, url: string) {
  const result = await readSystemUntilDone(target, url);
  if (result) {
    set({ download: result });
    return;
  }
  // The newer build's own sync returned early while this one showed; it decides now.
  set({ download: { kind: "none" } });
  await syncPhoneDownload({ asked: false });
}

/** The download's end state; null when a newer build replaced it. */
async function readSystemUntilDone(
  target: PhoneDownloadTarget,
  url: string,
): Promise<ForkUpdateDownload | null> {
  for (;;) {
    // A newer build replaced this one (its stale download was just removed).
    if (phoneDownloadTarget(get().source)?.url !== url) return null;
    const status = await apkDownloader?.status(url).catch(() => null);
    // Cancel removed the download, maybe while this read was on its way.
    if (cancelledPath === target.apkPath) return { kind: "waitingTap" };
    if (!status) return { kind: "failed", path: target.apkPath, failure: { kind: "error" } };
    const next = phoneDownloadFromSystem(status, {
      path: target.apkPath,
      expectedBytes: target.bytes,
    });
    if (next.kind !== "downloading") {
      if (next.kind === "failed") {
        console.warn("[fork-updates] APK download failed", `DownloadManager ${status.reason}`);
      }
      return next;
    }
    showProgress(next);
    await sleep(SYSTEM_POLL_MS);
  }
}

/** Sets the download's progress when its whole-percent step changed; the card counts in MB. */
function showProgress(next: ForkUpdateDownload): void {
  const current = get().download;
  if (
    current.kind === "downloading" &&
    next.kind === "downloading" &&
    current.percent === next.percent &&
    current.totalBytes === next.totalBytes
  ) {
    return;
  }
  set({ download: next });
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

/** Removes every update APK but `target`'s, in Saved and in Android's downloads. */
async function keepOnlyApk(target: PhoneDownloadTarget | null): Promise<void> {
  await removeStaleApks(target?.apkPath ?? null);
  await apkDownloader
    ?.removeExcept(target?.url ?? null, GITHUB_APK_URL_PART)
    .catch(warnApkRemovalFailed);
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
  const target = phoneDownloadTarget(get().source);
  if (!target || get().download.kind !== "ready") return;
  const install = await readyInstall(target);
  if (!install) {
    set({ download: { kind: "none" } });
    return;
  }
  await install().catch((error: unknown) => {
    console.warn("[fork-updates] APK install did not start", error);
    set({ download: { kind: "failed", path: target.apkPath, failure: { kind: "error" } } });
  });
}

/** Opens the installer on the finished system download, or on the Saved copy from the host. */
async function readyInstall(target: PhoneDownloadTarget): Promise<(() => Promise<void>) | null> {
  const system = target.url ? await apkDownloader?.status(target.url).catch(() => null) : null;
  const contentUri = system?.state === "successful" ? system.contentUri : null;
  if (contentUri) return () => installPackageUri(contentUri);
  const file = await getOfflineFile(target.serverId, target.apkPath);
  return file ? () => installSavedPackage(file) : null;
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
      await sleep(INSTALL_POLL_MS);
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
      await sleep(wait);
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

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** Waits up to 15 s for the host's connection; false when it did not come. */
async function waitForHost(serverId: string): Promise<boolean> {
  const deadline = Date.now() + HOST_WAIT_MS;
  while (!useSessionStore.getState().sessions[serverId]?.client?.isConnected) {
    if (Date.now() >= deadline) return false;
    await sleep(HOST_POLL_MS);
  }
  return true;
}

/**
 * A tap on "Paseo update ready". It can wake the app from closed, so wait for this app's build
 * and the host's connection, ask the host again, then update.
 */
export async function openForkUpdateFromPush(serverId: string): Promise<void> {
  if (!get().own) await loadOwnForkBuild();
  if (!(await waitForHost(serverId))) return;
  await refreshForkUpdates();
  if (get().source?.status.updateAvailable) await startForkUpdate();
}
