import { requireOptionalNativeModule } from "expo-modules-core";

// Fork-only (Khang5687/paseo): Android's DownloadManager for the fork update APK. See
// android/src/main/java/sh/paseo/apkdownload/PaseoApkDownloadModule.kt and "Phone" in
// docs/fork-updates.md.

/** One APK download as Android's DownloadManager reports it. */
export interface ApkDownloadStatus {
  state: "pending" | "running" | "paused" | "successful" | "failed";
  downloaded: number;
  /** -1 until the server sent the size. */
  total: number;
  /** DownloadManager's COLUMN_REASON: a pause reason, an error code or an HTTP status. */
  reason: number;
  /** The finished file for the installer (`content://downloads/...`); null until it finishes. */
  contentUri: string | null;
}

export interface ApkDownloader {
  start(url: string, fileName: string, title: string, allowMetered: boolean): Promise<number>;
  status(url: string): Promise<ApkDownloadStatus | null>;
  removeExcept(keepUrl: string | null, urlPart: string): Promise<number>;
}

/** Null on iOS, web, and an Android binary built before the module. */
export const apkDownloader = requireOptionalNativeModule<ApkDownloader>("PaseoApkDownload");
