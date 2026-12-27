package sh.paseo.files

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors

/** One page's size in PDF points. */
class PageSize(val width: Int, val height: Int)

/**
 * A PDF drawn by Android's own engine. PdfRenderer allows one open page at a time and is not
 * thread safe, so everything runs on one thread of its own; answers come back on the main thread.
 */
class PdfDocument(context: Context, private val uri: Uri) {
  private val resolver = context.applicationContext.contentResolver
  private val worker = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var closed = false
  private var renderer: PdfRenderer? = null

  fun load(onPages: (List<PageSize>) -> Unit, onFailed: (locked: Boolean) -> Unit) =
    worker.execute {
      try {
        val descriptor = resolver.openFileDescriptor(uri, "r") ?: throw IllegalStateException("No file at $uri")
        val opened =
          try {
            PdfRenderer(descriptor)
          } catch (error: Exception) {
            descriptor.close()
            throw error
          }
        renderer = opened
        val pages = sizesOf(opened)
        answer { onPages(pages) }
      } catch (error: Exception) {
        // SecurityException is the engine's word for a PDF with a password.
        answer { onFailed(error is SecurityException) }
      }
    }

  /** A page the engine cannot open takes the size of the one before it, and stays white. */
  private fun sizesOf(opened: PdfRenderer): List<PageSize> {
    var last: PageSize? = null
    val sizes =
      List(opened.pageCount) { index ->
        try {
          val size = opened.openPage(index).use { PageSize(it.width, it.height) }
          // What it finds in place of a page has no size.
          check(size.width > 0 && size.height > 0)
          size.also { last = it }
        } catch (error: Exception) {
          last ?: A4
        }
      }
    if (last == null) throw IllegalStateException("No page of $uri can be opened")
    return sizes
  }

  /**
   * Draws the part of page `index` that starts at (`left`, `top`) into a `width` x `height`
   * picture, with the page `scale` pixels to the point. `wanted` is asked right before the work,
   * so a page that was scrolled past costs nothing; it answers null then. It runs on the worker.
   */
  fun draw(
    index: Int,
    scale: Float,
    left: Float,
    top: Float,
    width: Int,
    height: Int,
    wanted: () -> Boolean,
    onDrawn: (Bitmap?) -> Unit,
  ) =
    worker.execute {
      val source = renderer
      if (closed || source == null || !wanted()) {
        answer { onDrawn(null) }
        return@execute
      }
      val picture =
        try {
          val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
          bitmap.eraseColor(Color.WHITE)
          val place = Matrix().apply {
            setScale(scale, scale)
            postTranslate(-left, -top)
          }
          source.openPage(index).use { it.render(bitmap, null, place, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) }
          bitmap
        } catch (error: Exception) {
          blank()
        } catch (error: OutOfMemoryError) {
          blank()
        }
      answer { onDrawn(picture) }
    }

  /** Stands in for a page the engine cannot draw, so the view does not ask for it forever. */
  private fun blank() = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }

  fun close() {
    closed = true
    worker.execute {
      renderer?.close()
      renderer = null
    }
    worker.shutdown()
  }

  private fun answer(run: () -> Unit) {
    main.post { if (!closed) run() }
  }

  private companion object {
    val A4 = PageSize(595, 842)
  }
}
