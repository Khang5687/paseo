package sh.paseo.files

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class PaseoFilesModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("PaseoFiles")

    // The document stays hidden from other apps until it is whole (IS_PENDING).
    AsyncFunction("saveToDownloads") { fileUri: String, size: Double, folder: String, name: String, mimeType: String ->
      val resolver = context.contentResolver
      val target =
        resolver.insert(
          MediaStore.Downloads.EXTERNAL_CONTENT_URI,
          ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/$folder")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
          },
        ) ?: throw IOException("Android did not make the file in Downloads")
      try {
        val source =
          resolver.openInputStream(Uri.parse(fileUri)) ?: throw IOException("Cannot read $fileUri")
        source.use { input ->
          val output = resolver.openOutputStream(target, "w") ?: throw IOException("Cannot write $target")
          output.use { input.copyTo(it, COPY_BUFFER) }
        }
        // The size of the file that is there, not of what was sent to it.
        val landed = resolver.openFileDescriptor(target, "r")?.use { it.statSize } ?: 0L
        if (landed != size.toLong()) throw IOException("Only $landed of ${size.toLong()} bytes arrived")
        forgetDeletedFile(target, folder)
        resolver.update(
          target,
          ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) },
          null,
          null,
        )
        target.toString()
      } catch (error: Exception) {
        resolver.delete(target, null, null)
        throw error
      }
    }

    // A chooser never goes straight to one app, unlike a plain ACTION_VIEW after "Always".
    AsyncFunction("chooseApp") { contentUri: String, mimeType: String ->
      val view =
        Intent(Intent.ACTION_VIEW)
          .setDataAndType(Uri.parse(contentUri), mimeType)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      if (context.packageManager.queryIntentActivities(view, 0).isEmpty()) return@AsyncFunction false
      val chooser =
        Intent.createChooser(view, null)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(chooser)
      true
    }

    View(PdfView::class) {
      Events("onPage", "onFailed")
      Prop("uri") { view: PdfView, uri: String -> view.open(uri) }
      OnViewDestroys { view: PdfView -> view.close() }
    }
  }

  /**
   * Android can still list a file that was deleted from the folder. It then moves the new file of
   * that name into place and refuses to record it ("UNIQUE constraint failed: files._data"), so a
   * whole file reads as a failed save. `insert` picked a name no file has, so whatever is listed
   * under it is stale, and scanning a path with no file takes it off the list.
   */
  private fun forgetDeletedFile(target: Uri, folder: String) {
    val name =
      context.contentResolver
        .query(target, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
        ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: return
    @Suppress("DEPRECATION")
    val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
    val scanned = CountDownLatch(1)
    MediaScannerConnection.scanFile(context, arrayOf(File(downloads, "$folder/$name").path), null) { _, _ ->
      scanned.countDown()
    }
    scanned.await(SCAN_SECONDS, TimeUnit.SECONDS)
  }

  private companion object {
    const val COPY_BUFFER = 1 shl 18
    const val SCAN_SECONDS = 5L
  }
}
