package sh.paseo.files

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

class PaseoFilesModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /**
   * Saves run here, one at a time. Expo's own queue is one thread for every module, so a long
   * copy there would hold up all of them, the clipboard for one.
   */
  private val saves = CoroutineScope(Dispatchers.IO.limitedParallelism(1) + SupervisorJob())

  override fun definition() = ModuleDefinition {
    Name("PaseoFiles")

    // The document stays hidden from other apps until it is whole (IS_PENDING).
    AsyncFunction("saveToDownloads") { fileUri: String, size: Double, folder: String, name: String, mimeType: String ->
      forgetDeletedFiles(folder)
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
        copyWhole(fileUri, size.toLong(), target)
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
    }.runOnQueue(saves)

    // A folder from Android's picker cannot hide a file, so what is not whole yet is called ".part".
    AsyncFunction("saveToFolder") { fileUri: String, size: Double, folderUri: String, name: String, mimeType: String ->
      val resolver = context.contentResolver
      val tree = Uri.parse(folderUri)
      val folderId =
        if (DocumentsContract.isDocumentUri(context, tree)) DocumentsContract.getDocumentId(tree)
        else DocumentsContract.getTreeDocumentId(tree)
      val folder = DocumentsContract.buildDocumentUriUsingTree(tree, folderId)
      fun newDocument(type: String, called: String): Uri =
        DocumentsContract.createDocument(resolver, folder, type, called)
          ?: throw IOException("Android did not make the file in the folder")

      val part = newDocument("application/octet-stream", "$name.part")
      // Some places that are not on the phone cannot rename; there the file gets its name at once.
      val target =
        if (canRename(part)) part
        else {
          DocumentsContract.deleteDocument(resolver, part)
          newDocument(mimeType, name)
        }
      try {
        copyWhole(fileUri, size.toLong(), target)
        // Numbers a taken name, as createDocument does.
        val saved = if (target == part) DocumentsContract.renameDocument(resolver, part, name) else target
        (saved ?: throw IOException("Android did not give the file its name")).toString()
      } catch (error: Exception) {
        runCatching { DocumentsContract.deleteDocument(resolver, target) }
        throw error
      }
    }.runOnQueue(saves)

    OnDestroy { saves.cancel() }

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

  private fun copyWhole(fileUri: String, size: Long, target: Uri) {
    val resolver = context.contentResolver
    val source = resolver.openInputStream(Uri.parse(fileUri)) ?: throw IOException("Cannot read $fileUri")
    source.use { input ->
      val output = resolver.openOutputStream(target, "w") ?: throw IOException("Cannot write $target")
      output.use { input.copyTo(it, COPY_BUFFER) }
    }
    // The size of the file that is there, not of what was sent to it. A place that is not on the
    // phone may answer with a pipe, which has none (-1); there the write that gave no error counts.
    val landed = resolver.openFileDescriptor(target, "r")?.use { it.statSize } ?: 0L
    if (landed >= 0 && landed != size) throw IOException("Only $landed of $size bytes arrived")
  }

  private fun canRename(document: Uri): Boolean =
    context.contentResolver
      .query(document, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null)
      ?.use { it.moveToFirst() && it.getInt(0) and DocumentsContract.Document.FLAG_SUPPORTS_RENAME != 0 }
      ?: false

  /**
   * Android can still list a file that was deleted from the folder. It then moves the new file of
   * that name into place and refuses to record it ("UNIQUE constraint failed: files._data"), so a
   * whole file reads as a failed save. A scan takes what is gone off the list. It covers the whole
   * folder, because a taken name gets its number only at the end.
   */
  private fun forgetDeletedFiles(folder: String) {
    @Suppress("DEPRECATION")
    val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
    val scanned = CountDownLatch(1)
    MediaScannerConnection.scanFile(context, arrayOf(File(downloads, folder).path), null) { _, _ ->
      scanned.countDown()
    }
    scanned.await(SCAN_SECONDS, TimeUnit.SECONDS)
  }

  private companion object {
    const val COPY_BUFFER = 1 shl 18
    const val SCAN_SECONDS = 5L
  }
}
