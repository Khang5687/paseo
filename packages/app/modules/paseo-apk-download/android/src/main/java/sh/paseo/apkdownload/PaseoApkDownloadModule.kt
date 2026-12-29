package sh.paseo.apkdownload

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * Fork-only (Khang5687/paseo): downloads the fork update APK with Android's DownloadManager. The
 * system process does the download, so it keeps going when the app leaves the screen or is
 * closed, waits out a dropped network, and never touches the app's JS thread. Downloads are
 * found again by their URL; DownloadManager only lists this app's own downloads. See "Phone" in
 * docs/fork-updates.md.
 */
class PaseoApkDownloadModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  private val manager: DownloadManager
    get() = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager

  private val downloadDir: File?
    get() = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)

  override fun definition() = ModuleDefinition {
    Name("PaseoApkDownload")

    // Returns the download's id. A download of `url` that is still going (or done) is kept, so a
    // second tap or a relaunch never starts it again. A tap (`allowMetered`) restarts one that
    // waits for Wi-Fi, since the tap allows mobile data.
    AsyncFunction("start") { url: String, fileName: String, title: String, allowMetered: Boolean ->
      val existing = rows().filter { it.url == url }
      val live = existing.firstOrNull { it.status != DownloadManager.STATUS_FAILED }
      val waitsForWifi =
        live != null &&
          live.status == DownloadManager.STATUS_PAUSED &&
          live.reason == DownloadManager.PAUSED_QUEUED_FOR_WIFI
      if (live != null && !(allowMetered && waitsForWifi)) return@AsyncFunction live.id.toDouble()
      for (row in existing) manager.remove(row.id)
      val dir = downloadDir ?: throw IllegalStateException("No app download folder")
      // DownloadManager renames instead of overwriting; a leftover file would change the name.
      File(dir, fileName).delete()
      val request =
        DownloadManager.Request(Uri.parse(url))
          .setTitle(title)
          .setMimeType(APK_MIME_TYPE)
          .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
          .setAllowedOverMetered(allowMetered)
          .setAllowedOverRoaming(allowMetered)
          .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
      manager.enqueue(request).toDouble()
    }

    // The newest download of `url`, or null. A finished download whose file is gone is removed
    // and reads as null, so the app downloads it again.
    AsyncFunction("status") { url: String ->
      val row = rows().filter { it.url == url }.maxByOrNull { it.id } ?: return@AsyncFunction null
      val successful = row.status == DownloadManager.STATUS_SUCCESSFUL
      if (successful && row.file?.exists() != true) {
        manager.remove(row.id)
        return@AsyncFunction null
      }
      mapOf(
        "state" to stateName(row.status),
        "downloaded" to row.downloaded.toDouble(),
        "total" to row.total.toDouble(),
        "reason" to row.reason,
        // content://downloads/...: the installer reads it with the grant the app passes on.
        "contentUri" to if (successful) manager.getUriForDownloadedFile(row.id)?.toString() else null,
      )
    }

    // Removes (and deletes the files of) every download whose URL contains `urlPart`, except
    // `keepUrl`'s: older builds' APKs, or every APK once the phone runs the newest build. Update
    // APKs no download names go too.
    AsyncFunction("removeExcept") { keepUrl: String?, urlPart: String ->
      val (stale, kept) = rows().partition { it.url.contains(urlPart) && it.url != keepUrl }
      for (row in stale) manager.remove(row.id)
      downloadDir?.let { dir ->
        val claimed = listOfNotNull(keepUrl) + kept.flatMap { listOfNotNull(it.url, it.file?.name) }
        val names = dir.list().orEmpty().asList()
        for (name in LeftoverUpdates.pick(names, claimed)) File(dir, name).delete()
      }
      stale.size
    }
  }

  private class Row(
    val id: Long,
    val url: String,
    val status: Int,
    val reason: Int,
    val downloaded: Long,
    val total: Long,
    val file: File?,
  )

  private fun rows(): List<Row> {
    val rows = mutableListOf<Row>()
    // No answer is not "no downloads": removeExcept would delete a running download's file.
    val answer = checkNotNull(manager.query(DownloadManager.Query())) { "No download list" }
    answer.use { cursor ->
      val id = cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_ID)
      val url = cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_URI)
      val status = cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)
      val reason = cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)
      val downloaded = cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)
      val total = cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
      val local = cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_LOCAL_URI)
      while (cursor.moveToNext()) {
        rows.add(
          Row(
            id = cursor.getLong(id),
            url = cursor.getString(url) ?: "",
            status = cursor.getInt(status),
            reason = cursor.getInt(reason),
            downloaded = cursor.getLong(downloaded),
            total = cursor.getLong(total),
            file = cursor.getString(local)?.let { Uri.parse(it).path }?.let { File(it) },
          ),
        )
      }
    }
    return rows
  }

  private fun stateName(status: Int): String =
    when (status) {
      DownloadManager.STATUS_PENDING -> "pending"
      DownloadManager.STATUS_RUNNING -> "running"
      DownloadManager.STATUS_PAUSED -> "paused"
      DownloadManager.STATUS_SUCCESSFUL -> "successful"
      else -> "failed"
    }

  private companion object {
    const val APK_MIME_TYPE = "application/vnd.android.package-archive"
  }
}
