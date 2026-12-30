import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import type { OfflineSaveResult } from "@/offline-files/saver";
import type { ApkDownloadStatus } from "../../modules/paseo-apk-download";

// Fork-only (Khang5687/paseo): the fork update feed in the app. The build host's daemon says
// which fork build is newest; this decides what the card and Settings › About show and what the
// phone does next. See docs/fork-updates.md.

export type ForkUpdatePlatform = "android" | "ios" | "mac";

/** The sidebar card's id; the phone sidebar shows only this card. */
export const FORK_UPDATE_CALLOUT_ID = "fork-update";

/** The fork main commit this app was built from. */
export interface ForkBuildIdentity {
  id: string | null;
  sha: string;
  builtAt: string | null;
}

/**
 * What one feed said: the first host that has a feed, or, on a Mac that reaches none, the GitHub
 * feed the desktop app reads (`serverId` null). A GitHub-mode Restart stops the agents. An iPhone
 * or iPad always reads GitHub (`describeIosUpdate`).
 */
export interface ForkUpdateSource {
  serverId: string | null;
  status: ForkUpdatesStatus;
  /** `status.changes` may miss some, so nothing says how many there are. */
  partialChanges?: boolean;
}

/**
 * Why the phone's download failed. The raw error goes to the console only: on a phone it is a long
 * `ENOENT … /path` line that tells the owner nothing he can act on.
 */
export type ForkDownloadFailure =
  | { kind: "error" }
  | { kind: "tooLarge"; maxFileMb: number }
  | { kind: "noSpace" };

/**
 * How far the phone's download is. `totalBytes` is 0 until the size is known. Only Android's
 * DownloadManager can stop a download (`cancellable`); one over the daemon connection runs to its
 * end.
 */
export interface ForkDownloadProgress {
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  cancellable: boolean;
}

/** The phone's copy of the newest APK. `path` is the APK whose download failed. */
export type ForkUpdateDownload =
  | { kind: "none" }
  | { kind: "waitingWifi" }
  | { kind: "waitingTap" }
  | ({ kind: "downloading" } & ForkDownloadProgress)
  | { kind: "ready" }
  | { kind: "failed"; path: string; failure: ForkDownloadFailure };

/** The phone's download as it reads at `received` of `total` bytes; 100% is for a finished file. */
export function forkDownloadProgress(input: {
  received: number;
  total: number;
  cancellable: boolean;
}): ForkUpdateDownload {
  const { received, total, cancellable } = input;
  const percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
  return { kind: "downloading", percent, receivedBytes: received, totalBytes: total, cancellable };
}

// Decimal MB, like Android's own download notification.
const MB = 1_000_000;

/** The card's "141 of 190 MB", in whole MB; null until the size is known. */
export function formatForkDownloadedMb(
  progress: Pick<ForkDownloadProgress, "receivedBytes" | "totalBytes">,
): { received: number; total: number } | null {
  if (progress.totalBytes <= 0) return null;
  return {
    received: Math.round(progress.receivedBytes / MB),
    total: Math.round(progress.totalBytes / MB),
  };
}

/**
 * The ☰ button on the phone: a ring that fills while the update downloads, and a dot while a
 * downloaded update waits to install.
 */
export function forkUpdateMenuMark(input: {
  updateAvailable: boolean;
  download: ForkUpdateDownload;
}): { kind: "ring"; percent: number } | { kind: "dot" } | null {
  if (!input.updateAvailable) return null;
  if (input.download.kind === "downloading")
    return { kind: "ring", percent: input.download.percent };
  if (input.download.kind === "ready") return { kind: "dot" };
  return null;
}

/** The phone's copy after a download of `path` ended. */
export function phoneDownloadAfterSave(
  result: OfflineSaveResult,
  path: string,
): ForkUpdateDownload {
  switch (result.status) {
    case "saved":
    case "fresh":
      return { kind: "ready" };
    case "tooLarge":
      return { kind: "failed", path, failure: { kind: "tooLarge", maxFileMb: result.maxFileMb } };
    case "failed":
      return {
        kind: "failed",
        path,
        failure: NO_SPACE_ERROR.test(result.error) ? { kind: "noSpace" } : { kind: "error" },
      };
  }
}

// What expo-file-system says when the phone's storage is full mid-write.
const NO_SPACE_ERROR = /no space left on device|ENOSPC/i;
// android.app.DownloadManager.ERROR_INSUFFICIENT_SPACE
const DOWNLOAD_MANAGER_NO_SPACE = 1006;
// android.app.DownloadManager.PAUSED_QUEUED_FOR_WIFI
const DOWNLOAD_MANAGER_QUEUED_FOR_WIFI = 3;

/**
 * The phone's copy from what Android's DownloadManager says about the download of `path`'s
 * GitHub copy. A finished file must have the size the feed gave. A download that started by
 * itself on Wi-Fi and lost it waits for Wi-Fi (a tap downloads on mobile data); any other pause
 * (no network, waiting to retry) still reads as downloading, since the system resumes it.
 */
export function phoneDownloadFromSystem(
  download: ApkDownloadStatus,
  input: { path: string; expectedBytes: number | null },
): ForkUpdateDownload {
  const { path, expectedBytes } = input;
  switch (download.state) {
    case "successful":
      return expectedBytes === null || download.downloaded === expectedBytes
        ? { kind: "ready" }
        : { kind: "failed", path, failure: { kind: "error" } };
    case "failed":
      return {
        kind: "failed",
        path,
        failure:
          download.reason === DOWNLOAD_MANAGER_NO_SPACE ? { kind: "noSpace" } : { kind: "error" },
      };
    case "paused":
      return download.reason === DOWNLOAD_MANAGER_QUEUED_FOR_WIFI
        ? { kind: "waitingWifi" }
        : systemProgress(download, expectedBytes);
    case "pending":
    case "running":
      return systemProgress(download, expectedBytes);
  }
}

function systemProgress(
  download: ApkDownloadStatus,
  expectedBytes: number | null,
): ForkUpdateDownload {
  const total = download.total > 0 ? download.total : (expectedBytes ?? 0);
  return forkDownloadProgress({ received: download.downloaded, total, cancellable: true });
}

/**
 * The Mac's Restart: the install script runs, then the window restarts. `rolledBack`: a GitHub-mode
 * update was installed but did not start, the old app came back, and that build is not offered
 * again. `message` is the end of the run's log (Settings › About shows it); `logPath` is the log.
 * `startedAt`: when this window's Restart started the run; none for a failure read back from
 * the GitHub swap's `update-failed.json`.
 */
export type ForkUpdateInstall =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "failed"; message: string; logPath?: string; startedAt?: string }
  | { kind: "rolledBack" };

/** The last GitHub-mode Restart that did not finish (the desktop app's `update-failed.json`). */
export interface DesktopForkGithubFailure {
  sha: string;
  rolledBack: boolean;
  message: string;
}

/**
 * The Restart state after a GitHub feed check. A rolled-back build stays rolled back while it is
 * the newest; a newer build is offered again. A swap that stopped before replacing the app shows
 * why until the next Restart, unless another failure already shows.
 */
export function macInstallAfterGithubCheck(input: {
  failed: DesktopForkGithubFailure | null;
  newestSha: string | null;
  current: ForkUpdateInstall;
}): ForkUpdateInstall {
  const { failed, current } = input;
  if (current.kind === "running") return current;
  if (failed?.rolledBack && failed.sha === input.newestSha) return { kind: "rolledBack" };
  if (failed && !failed.rolledBack && current.kind === "idle") {
    return { kind: "failed", message: failed.message };
  }
  return current.kind === "rolledBack" ? { kind: "idle" } : current;
}

/**
 * The Mac's copy of the newest build, fetched and smoke-tested in the background so Restart only
 * swaps the app. `none`: no update, or no background download on this Mac yet (Restart then
 * fetches and tests it itself). `waitingCharger`: the Mac is on battery; the download starts by
 * itself when the charger goes in.
 */
export type ForkUpdatePrefetch =
  | { kind: "none" }
  | { kind: "waitingCharger" }
  | { kind: "downloading" }
  | { kind: "ready" }
  | { kind: "failed"; message: string; logPath?: string };

/** What the desktop app says about its background download (packages/desktop fork-update.ts). */
export interface DesktopForkPrefetch {
  run:
    | { status: "unavailable" | "idle" }
    | { status: "running" | "done" | "waitingCharger"; buildId: string }
    | { status: "failed"; buildId: string; message: string; logPath?: string };
  ready: { sha: string } | null;
}

/**
 * The Mac's next step for an update it has not installed. The ready copy counts when it is the
 * newest build or a later one (a later build that changed nothing the Mac ships is the one
 * Restart installs). Otherwise it downloads, once per build: a failed download waits for Retry.
 * With automatic downloads off it starts only on Retry; Restart then fetches the build itself.
 */
export function nextMacStep(input: {
  status: ForkUpdatesStatus;
  desktop: DesktopForkPrefetch;
  retry: boolean;
  autoDownload: boolean;
}): { prefetch: ForkUpdatePrefetch; start: boolean } {
  const { status, desktop } = input;
  const newest = status.newest;
  if (!status.updateAvailable || !newest) return { prefetch: { kind: "none" }, start: false };
  const run = desktop.run;
  const doneForNewest = run.status === "done" && run.buildId === newest.id;
  if (doneForNewest || readyCovers(status, newest.id, desktop.ready?.sha ?? null)) {
    return { prefetch: { kind: "ready" }, start: false };
  }
  if (run.status === "unavailable") return { prefetch: { kind: "none" }, start: false };
  if (run.status === "running") return { prefetch: { kind: "downloading" }, start: false };
  if (run.status === "waitingCharger" && run.buildId === newest.id) {
    return { prefetch: { kind: "waitingCharger" }, start: false };
  }
  if (run.status === "failed" && run.buildId === newest.id && !input.retry) {
    return {
      prefetch: { kind: "failed", message: run.message, logPath: run.logPath },
      start: false,
    };
  }
  if (!input.retry && !input.autoDownload) return { prefetch: { kind: "none" }, start: false };
  return { prefetch: { kind: "downloading" }, start: true };
}

function readyCovers(status: ForkUpdatesStatus, newestId: string, readySha: string | null) {
  if (readySha === null) return false;
  if (status.newest?.sha === readySha) return true;
  // Builds are newest first.
  const readyIndex = status.builds.findIndex((build) => build.sha === readySha);
  const newestIndex = status.builds.findIndex((build) => build.id === newestId);
  return readyIndex !== -1 && newestIndex !== -1 && readyIndex <= newestIndex;
}

/** The host to update from: the first one whose daemon has a feed (the build host). */
export function pickForkUpdateSource(
  answers: readonly ForkUpdateSource[],
): ForkUpdateSource | null {
  return answers.find((answer) => answer.status.feed) ?? null;
}

export type PhoneStep = "ready" | "download" | "waitWifi" | "waitTap" | "keepFailed";

/**
 * The phone's next step for an update it has not installed. A saved copy of the right size is
 * ready. A tap (`asked`) downloads on any network. Without one: a failed download of this build
 * stays failed; a cancelled one waits for a tap; with automatic downloads off it waits for a tap;
 * on it downloads on Wi-Fi and waits on mobile data.
 */
export function nextPhoneStep(input: {
  savedBytes: number | null;
  expectedBytes: number | null;
  onUnmeteredNetwork: boolean;
  asked: boolean;
  autoDownload: boolean;
  /** This build's download failed and nobody tapped since. */
  failedBefore: boolean;
  /** The owner cancelled this build's download and has not tapped Download now since. */
  cancelled: boolean;
}): PhoneStep {
  if (input.savedBytes !== null && input.savedBytes === input.expectedBytes) return "ready";
  if (input.asked) return "download";
  if (input.failedBefore) return "keepFailed";
  if (input.cancelled || !input.autoDownload) return "waitTap";
  return input.onUnmeteredNetwork ? "download" : "waitWifi";
}

/** "Nov 30 · 08:56", in this device's time zone; the build list and the push say it the same. */
export function formatForkBuildLabel(builtAt: string | null | undefined, locale?: string): string {
  if (!builtAt) return "";
  const date = new Date(builtAt);
  if (Number.isNaN(date.getTime())) return builtAt;
  const day = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${day} · ${time}`;
}

/**
 * The label of the build this app is. The feed's time wins when it has the build: that is when the
 * build came out, and it can be hours after the app was made.
 */
export function formatOwnForkBuildLabel(
  own: ForkBuildIdentity,
  status: Pick<ForkUpdatesStatus, "builds"> | null,
  locale?: string,
): string {
  const published = status?.builds.find((build) => build.sha === own.sha);
  return formatForkBuildLabel(published?.builtAt ?? own.builtAt, locale) || own.sha.slice(0, 9);
}

/** A change as the What's new list shows it: `#245 Update card`, or the upstream sync's title. */
export function formatForkChange(change: { pr: number | null; title: string }): string {
  return change.pr === null ? change.title : `#${change.pr} ${change.title}`;
}

export interface ForkBuildEntry {
  id: string;
  builtAt: string;
  changes: ForkUpdatesStatus["builds"][number]["changes"];
  /** Part of the update this app has not installed yet. */
  isNew: boolean;
  /** The build this app runs. */
  isYours: boolean;
}

/** The feed's builds, newest first, marked with the one this app runs and the update's builds. */
export function describeForkBuilds(status: ForkUpdatesStatus, ownSha: string): ForkBuildEntry[] {
  const ownIndex = status.builds.findIndex((build) => build.sha === ownSha);
  const newestIndex = status.builds.findIndex((build) => build.id === status.newest?.id);
  return status.builds.map((build, index) => ({
    id: build.id,
    builtAt: build.builtAt,
    changes: build.changes,
    isYours: index === ownIndex,
    // Builds after the newest app build changed only tests or scripts: not in this update.
    isNew: status.updateAvailable && index >= newestIndex && (ownIndex === -1 || index < ownIndex),
  }));
}

export type ForkUpdateCardAction =
  | "whatsNew"
  | "update"
  | "downloadNow"
  | "cancel"
  | "restart"
  | "retry"
  | "openBariStore";

export type ForkUpdateCard =
  | { kind: "phoneReady"; actions: ForkUpdateCardAction[] }
  // BariStore downloads and installs it.
  | { kind: "iosAvailable"; actions: ForkUpdateCardAction[] }
  | { kind: "waitingWifi"; actions: ForkUpdateCardAction[] }
  | { kind: "waitingTap"; actions: ForkUpdateCardAction[] }
  // The bar and "X of Y MB" read the store, so the card stays the same object as it counts up.
  | { kind: "downloading"; actions: ForkUpdateCardAction[] }
  | { kind: "downloadFailed"; failure: ForkDownloadFailure; actions: ForkUpdateCardAction[] }
  | { kind: "macDownloading"; actions: ForkUpdateCardAction[] }
  // On battery the background download waits; Restart still fetches and installs it now.
  | { kind: "macWaitingCharger"; actions: ForkUpdateCardAction[] }
  | {
      kind: "macDownloadFailed";
      message: string;
      logPath?: string;
      actions: ForkUpdateCardAction[];
    }
  | { kind: "macReady"; actions: ForkUpdateCardAction[] }
  | { kind: "installing"; actions: ForkUpdateCardAction[] }
  | {
      kind: "installFailed";
      message: string;
      logPath?: string;
      startedAt?: string;
      actions: ForkUpdateCardAction[];
    }
  // A GitHub-mode update that did not start; no Restart until a newer build lands.
  | { kind: "rolledBack"; actions: ForkUpdateCardAction[] };

/**
 * The sidebar card. It shows while an update waits: it leaves when this app runs the newest
 * build. Only the error cards can be closed (`forkUpdateCardDismissalKey`). They say one plain
 * line and where the log is; Settings › About shows the end of the log.
 */
export function describeForkUpdateCard(input: {
  platform: ForkUpdatePlatform;
  updateAvailable: boolean;
  download: ForkUpdateDownload;
  install: ForkUpdateInstall;
  prefetch: ForkUpdatePrefetch;
}): ForkUpdateCard | null {
  if (!input.updateAvailable) return null;
  if (input.platform === "ios") {
    return { kind: "iosAvailable", actions: ["whatsNew", "openBariStore"] };
  }
  if (input.platform === "mac") {
    if (input.install.kind === "running") return { kind: "installing", actions: [] };
    if (input.install.kind === "rolledBack") return { kind: "rolledBack", actions: ["whatsNew"] };
    if (input.install.kind === "failed") {
      return {
        kind: "installFailed",
        message: input.install.message,
        logPath: input.install.logPath,
        startedAt: input.install.startedAt,
        actions: ["whatsNew", "restart"],
      };
    }
    switch (input.prefetch.kind) {
      case "downloading":
        return { kind: "macDownloading", actions: ["whatsNew"] };
      case "waitingCharger":
        return { kind: "macWaitingCharger", actions: ["whatsNew", "restart"] };
      case "failed":
        // Restart still works: it fetches and tests the build itself.
        return {
          kind: "macDownloadFailed",
          message: input.prefetch.message,
          logPath: input.prefetch.logPath,
          actions: ["retry", "restart"],
        };
      case "ready":
      case "none":
        return { kind: "macReady", actions: ["whatsNew", "restart"] };
    }
  }
  switch (input.download.kind) {
    case "ready":
      return { kind: "phoneReady", actions: ["whatsNew", "update"] };
    case "waitingWifi":
      return { kind: "waitingWifi", actions: ["whatsNew", "downloadNow"] };
    case "waitingTap":
      return { kind: "waitingTap", actions: ["whatsNew", "downloadNow"] };
    case "downloading":
      return {
        kind: "downloading",
        actions: input.download.cancellable ? ["whatsNew", "cancel"] : ["whatsNew"],
      };
    case "failed":
      return {
        kind: "downloadFailed",
        failure: input.download.failure,
        actions: ["whatsNew", "retry"],
      };
    case "none":
      return null;
  }
}

const OFFLINE_MESSAGE =
  /Could not resolve host|Could not resolve hostname|Network is unreachable|Operation timed out|Connection timed out/i;
const REASON_MAX_CHARS = 200;

/**
 * Why a Mac update step stopped, from the end of its log: the last non-empty line (about 200
 * characters), and whether the Mac simply had no network.
 */
export function describeForkUpdateFailure(message: string): {
  reason: string | null;
  offline: boolean;
} {
  const lines = message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1) ?? null;
  const reason =
    last !== null && last.length > REASON_MAX_CHARS
      ? `${last.slice(0, REASON_MAX_CHARS - 1)}…`
      : last;
  return { reason, offline: OFFLINE_MESSAGE.test(message) };
}

/**
 * The key a closed error card is remembered by on this device: that failure of that build. A
 * newer build or another kind of failure shows the card again, and so does a Restart tapped
 * again that stops again: the owner asked for it and waits for the answer. The other cards
 * cannot be closed.
 */
export function forkUpdateCardDismissalKey(
  card: ForkUpdateCard,
  newestBuildId: string | null,
): string | null {
  if (!newestBuildId) return null;
  switch (card.kind) {
    case "downloadFailed":
      return `fork-update:${newestBuildId}:downloadFailed:${card.failure.kind}`;
    case "installFailed":
      return card.startedAt
        ? `fork-update:${newestBuildId}:installFailed:${card.startedAt}`
        : `fork-update:${newestBuildId}:installFailed`;
    case "macDownloadFailed":
    case "rolledBack":
      return `fork-update:${newestBuildId}:${card.kind}`;
    default:
      return null;
  }
}
