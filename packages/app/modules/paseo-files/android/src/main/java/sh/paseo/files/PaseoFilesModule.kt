package sh.paseo.files

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.CancellationSignal
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

class PaseoFilesModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /**
   * Saves run here, one at a time. Expo's own queue is one thread for every module, so a long
   * copy there would hold up all of them, the clipboard for one.
   */
  private val saves = CoroutineScope(Dispatchers.IO.limitedParallelism(1) + SupervisorJob())

  /** Not one at a time: a picked folder that never answers would hold up every other save. */
  private val folders = CoroutineScope(Dispatchers.IO + SupervisorJob())

  /** By folder. An app behind a folder may give two new files with one name the same free name. */
  private val folderLocks = ConcurrentHashMap<String, Mutex>()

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

    AsyncFunction("findFolder") Coroutine { folderUri: String ->
      val tree = Uri.parse(folderUri)
      if (!mayWrite(tree)) return@Coroutine GONE
      val stop = CancellationSignal()
      val answer = folders.async { isThere(folderIn(tree), stop) }
      val there = withTimeoutOrNull(ANSWER_MS) { answer.await() }
      if (there == null) stop.cancel()
      if (there == true) THERE else if (there == false && isOnPhone(tree)) GONE else SILENT
    }

    // A folder from Android's picker cannot hide a file, so what is not whole yet is called ".part".
    AsyncFunction("saveToFolder") Coroutine {
      fileUri: String,
      size: Double,
      folderUri: String,
      name: String,
      mimeType: String ->
      val folder = folderIn(Uri.parse(folderUri))
      folderLocks.getOrPut(folder.toString()) { Mutex() }.withLock {
        folders.async { saveInto(folder, fileUri, size.toLong(), name, mimeType) }.await()
      }
    }

    OnDestroy {
      saves.cancel()
      folders.cancel()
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

  private fun saveInto(folder: Uri, fileUri: String, size: Long, name: String, mimeType: String): String {
    val resolver = context.contentResolver
    fun newDocument(type: String, called: String): Uri =
      DocumentsContract.createDocument(resolver, folder, type, called)
        ?: throw IOException("Android did not make the file in the folder")

    // An app may still list a folder it cannot reach. It refuses here, before any byte is written.
    val part =
      try {
        newDocument("application/octet-stream", "$name.part")
      } catch (error: Exception) {
        throw CodedException(NO_ANSWER, "The folder takes no file: ${error.message}", error)
      }
    // Some places that are not on the phone cannot rename; there the file gets its name at once.
    val target =
      if (canRename(part)) part
      else {
        DocumentsContract.deleteDocument(resolver, part)
        newDocument(mimeType, name)
      }
    try {
      copyWhole(fileUri, size, target)
      // Numbers a taken name, as createDocument does.
      val saved = if (target == part) DocumentsContract.renameDocument(resolver, part, name) else target
      return (saved ?: throw IOException("Android did not give the file its name")).toString()
    } catch (error: Exception) {
      runCatching { DocumentsContract.deleteDocument(resolver, target) }
      throw error
    }
  }

  private fun folderIn(tree: Uri): Uri =
    DocumentsContract.buildDocumentUriUsingTree(
      tree,
      if (DocumentsContract.isDocumentUri(context, tree)) DocumentsContract.getDocumentId(tree)
      else DocumentsContract.getTreeDocumentId(tree),
    )

  /** Android drops the permission when the user takes it back or removes the app behind the folder. */
  private fun mayWrite(tree: Uri): Boolean =
    context.contentResolver.persistedUriPermissions.any {
      it.isWritePermission &&
        DocumentsContract.isTreeUri(it.uri) &&
        authorityOf(it.uri) == authorityOf(tree) &&
        DocumentsContract.getTreeDocumentId(it.uri) == DocumentsContract.getTreeDocumentId(tree)
    }

  /** A folder of another profile is `<user>@<authority>`, and Android may keep it without the user. */
  private fun authorityOf(uri: Uri): String? = uri.authority?.substringAfterLast('@')

  /** Null when there is no answer. "Not found" and "I cannot reach it" both come back as false. */
  private fun isThere(folder: Uri, stop: CancellationSignal): Boolean? =
    runCatching {
        context.contentResolver.acquireUnstableContentProviderClient(folder)?.use { app ->
          val id = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
          app.query(folder, id, null, null, null, stop)?.use { it.moveToFirst() } ?: false
        }
      }
      .getOrNull()

  /** In the phone's own storage "not found" is the truth. An SD card or USB stick can come back. */
  private fun isOnPhone(tree: Uri): Boolean =
    authorityOf(tree) == "com.android.externalstorage.documents" &&
      DocumentsContract.getTreeDocumentId(tree).substringBefore(':') in setOf("primary", "home") &&
      Environment.getExternalStorageState() == Environment.MEDIA_MOUNTED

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
    const val ANSWER_MS = 10_000L
    const val NO_ANSWER = "ERR_FOLDER_NO_ANSWER"

    // What findFolder answers.
    const val THERE = "there"
    const val GONE = "gone"
    const val SILENT = "silent"
  }
}
