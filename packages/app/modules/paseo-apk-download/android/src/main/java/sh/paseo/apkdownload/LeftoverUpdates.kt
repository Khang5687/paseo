package sh.paseo.apkdownload

/**
 * Fork-only (Khang5687/paseo): which files in the app's download folder are update APKs that
 * nothing needs any more. DownloadManager deletes only the files of downloads it still lists.
 */
internal object LeftoverUpdates {
  // The names the build host gives its APKs (scripts/fork-android-publish.mjs), also as
  // DownloadManager renames a second copy ("…-1.apk").
  private val UPDATE_APK = Regex("Paseo-android-arm64-.+\\.apk")

  /** `claimed` holds a URL or a file name for each file that must stay; its last segment counts. */
  fun pick(names: List<String>, claimed: Collection<String>): List<String> {
    val keep = claimed.mapTo(HashSet()) { it.substringAfterLast('/') }
    return names.filter { UPDATE_APK.matches(it) && it !in keep }
  }
}
