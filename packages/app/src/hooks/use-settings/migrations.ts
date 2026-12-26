import { z } from "zod";
import { readValidatedJson } from "@/storage/validated-storage";
import { APP_SETTINGS_KEY, SETTINGS_MIGRATIONS_KEY } from "./keys";
import {
  OFFLINE_FILE_LIMITS,
  type AppSettings,
  type KeyValueStorage,
  type PersistedAppSettings,
} from "./storage";

const AppliedMigrationsSchema = z.strictObject({ applied: z.array(z.string()) });

/**
 * `sendBehavior` defaulted to "interrupt" for the months before steering existed, and defaults
 * are materialized into storage on first load, so a stored "interrupt" cannot be told apart from
 * a deliberate one. This flips every stored "interrupt" to "steer" exactly once; picking
 * "interrupt" afterwards sticks.
 */
const STEER_DEFAULT_MIGRATION = "steer-default";

/** Existing mobile installs materialized the old 15px content default in storage. */
const MOBILE_CONTENT_16_MIGRATION = "mobile-content-16";

/**
 * The Saved library total defaulted to 500 MB and, like every default, was materialized into
 * storage on first load, so a stored 500 cannot be told apart from a deliberate one. This moves
 * every stored 500 to the new 2 GB default exactly once; picking 500 afterwards sticks.
 */
const OFFLINE_TOTAL_2GB_MIGRATION = "offline-total-2gb";
const OLD_OFFLINE_TOTAL_MB = 500;

/**
 * Fork-only (Khang5687/paseo): "Download updates automatically" defaulted to off everywhere and
 * was materialized into storage, so a stored off cannot be told apart from the old default. On
 * the Mac the background download now waits for the charger and runs at low priority, so it
 * defaults to on there: this turns every stored off on once. The phone keeps off, since its
 * download is the APK over its own data. Turning it off afterwards sticks.
 */
const MAC_FORK_AUTO_DOWNLOAD_MIGRATION = "mac-fork-auto-download";

/**
 * "Ask where to save" defaulted to on everywhere and was materialized into storage, so a stored on
 * cannot be told apart from the old default. Android now saves straight to Downloads/Paseo: this
 * turns every stored on off once there, except for someone who picked a folder, which only
 * happens after touching the setting. Turning it on afterwards sticks.
 */
const ANDROID_SYSTEM_DOWNLOADS_MIGRATION = "android-system-downloads";

function savedToSystemDownloads(settings: AppSettings): AppSettings {
  return settings.downloadAskWhere && settings.downloadFolderUri === null
    ? { ...settings, downloadAskWhere: false }
    : settings;
}

/**
 * Brings stored settings up to date, returning what the caller should use. Owns both writes so
 * the marker can only ever be written after the settings it describes: a failed marker write
 * leaves the migration to re-run harmlessly, while a failed settings write must leave the marker
 * unwritten or the migration is lost for good.
 */
export async function migrateAppSettings(
  settings: AppSettings,
  storage: KeyValueStorage,
  stored?: PersistedAppSettings,
  options: { native?: boolean; macDesktop?: boolean; systemDownloads?: boolean } = {},
): Promise<AppSettings> {
  const migrationMarker = await readValidatedJson(
    storage,
    SETTINGS_MIGRATIONS_KEY,
    AppliedMigrationsSchema,
  );
  const applied = new Set(migrationMarker?.applied ?? []);
  let addedMigration = false;

  let migrated = settings;
  if (!applied.has(STEER_DEFAULT_MIGRATION)) {
    migrated =
      migrated.sendBehavior === "interrupt" ? { ...migrated, sendBehavior: "steer" } : migrated;
    applied.add(STEER_DEFAULT_MIGRATION);
    addedMigration = true;
  }

  if (options.native && !applied.has(MOBILE_CONTENT_16_MIGRATION)) {
    migrated = migrated.contentFontSize === 15 ? { ...migrated, contentFontSize: 16 } : migrated;
    applied.add(MOBILE_CONTENT_16_MIGRATION);
    addedMigration = true;
  }

  if (!applied.has(OFFLINE_TOTAL_2GB_MIGRATION)) {
    migrated =
      migrated.offlineFilesMaxTotalMb === OLD_OFFLINE_TOTAL_MB
        ? { ...migrated, offlineFilesMaxTotalMb: OFFLINE_FILE_LIMITS.maxTotalMb.default }
        : migrated;
    applied.add(OFFLINE_TOTAL_2GB_MIGRATION);
    addedMigration = true;
  }

  if (options.macDesktop && !applied.has(MAC_FORK_AUTO_DOWNLOAD_MIGRATION)) {
    migrated = migrated.forkUpdatesAutoDownload
      ? migrated
      : { ...migrated, forkUpdatesAutoDownload: true };
    applied.add(MAC_FORK_AUTO_DOWNLOAD_MIGRATION);
    addedMigration = true;
  }

  if (options.systemDownloads && !applied.has(ANDROID_SYSTEM_DOWNLOADS_MIGRATION)) {
    migrated = savedToSystemDownloads(migrated);
    applied.add(ANDROID_SYSTEM_DOWNLOADS_MIGRATION);
    addedMigration = true;
  }

  if (!addedMigration) {
    return settings;
  }

  if (migrated !== settings) {
    const storedSidebarRowItems = stored?.sidebarRowItems ?? {};
    await storage.setItem(
      APP_SETTINGS_KEY,
      JSON.stringify({
        ...stored,
        ...migrated,
        sidebarRowItems: { ...storedSidebarRowItems, ...migrated.sidebarRowItems },
      }),
    );
  }

  await storage.setItem(SETTINGS_MIGRATIONS_KEY, JSON.stringify({ applied: [...applied] }));
  return migrated;
}
