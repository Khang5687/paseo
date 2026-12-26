package sh.paseo.files

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.net.Uri
import android.util.LruCache
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.widget.OverScroller
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * A PDF's pages under each other, as wide as the view. Drag scrolls, two fingers zoom, a double
 * tap zooms in and out. Each page on screen is drawn once at full width; while zoomed in, the
 * part on screen is drawn again sharp once the fingers rest.
 */
class PdfView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPage by EventDispatcher()
  private val onFailed by EventDispatcher()

  private val density = resources.displayMetrics.density
  private val gap = 8 * density
  private var uri: String? = null
  private var document: PdfDocument? = null
  private var pages: List<PageSize> = emptyList()
  /** Where each page starts, at zoom 1; the last entry is the end of the document. */
  private var tops = FloatArray(1)
  private var zoom = 1f
  private var offsetX = 0f
  private var offsetY = 0f
  private var shownPage = 0

  /** Whole pages at zoom 1, by page number. */
  private val pictures =
    object : LruCache<Int, Bitmap>(PICTURES_BYTES) {
      override fun sizeOf(key: Int, value: Bitmap) = value.byteCount
    }
  private val drawing = HashSet<Int>()

  /** The part of one page that is on screen, at the current zoom. */
  private class Sharp(val page: Int, val zoom: Float, val left: Float, val top: Float, val picture: Bitmap)
  private var sharp: List<Sharp> = emptyList()
  private var sharpRound = 0
  private val sharpen = Runnable { drawSharp() }

  private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
  private val paper = Paint().apply { color = Color.WHITE }
  private val place = RectF()
  private val scroller = OverScroller(context)

  private val scaleDetector =
    ScaleGestureDetector(
      context,
      object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
          holdTouch()
          return true
        }

        override fun onScale(detector: ScaleGestureDetector): Boolean {
          zoomTo(zoom * detector.scaleFactor, detector.focusX, detector.focusY)
          return true
        }
      },
    )

  private val gestureDetector =
    GestureDetector(
      context,
      object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(event: MotionEvent): Boolean {
          scroller.forceFinished(true)
          return true
        }

        override fun onScroll(start: MotionEvent?, event: MotionEvent, dx: Float, dy: Float): Boolean {
          // A sideways swipe on a page that fits belongs to the app: it opens the side panels.
          if (abs(dy) > abs(dx)) holdTouch()
          moveTo(offsetX + dx, offsetY + dy)
          return true
        }

        override fun onFling(start: MotionEvent?, event: MotionEvent, vx: Float, vy: Float): Boolean {
          scroller.fling(
            offsetX.roundToInt(), offsetY.roundToInt(), -vx.roundToInt(), -vy.roundToInt(),
            0, maxX().roundToInt(), 0, maxY().roundToInt(),
          )
          postInvalidateOnAnimation()
          return true
        }

        override fun onDoubleTap(event: MotionEvent): Boolean {
          zoomTo(if (zoom > 1.01f) 1f else DOUBLE_TAP_ZOOM, event.x, event.y)
          return true
        }
      },
    )

  init {
    setWillNotDraw(false)
    isClickable = true
  }

  fun open(next: String) {
    if (next == uri) return
    close()
    uri = next
    document =
      PdfDocument(context, Uri.parse(next)).also { opened ->
        opened.load(
          onPages = {
            pages = it
            measurePages()
          },
          onFailed = { locked -> onFailed(mapOf("locked" to locked)) },
        )
      }
  }

  fun close() {
    removeCallbacks(sharpen)
    scroller.forceFinished(true)
    document?.close()
    document = null
    uri = null
    pages = emptyList()
    tops = FloatArray(1)
    zoom = 1f
    offsetX = 0f
    offsetY = 0f
    shownPage = 0
    clearPictures()
  }

  private fun clearPictures() {
    pictures.evictAll()
    drawing.clear()
    sharp = emptyList()
    sharpRound += 1
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    if (width == oldWidth) {
      moveTo(offsetX, offsetY)
      return
    }
    // Turned to its side: stay at the same place in the document.
    val share = if (tops.last() > 0f) offsetY / (tops.last() * zoom) else 0f
    clearPictures()
    measurePages()
    moveTo(offsetX, share * tops.last() * zoom)
  }

  private fun measurePages() {
    if (width == 0 || pages.isEmpty()) return
    tops = FloatArray(pages.size + 1)
    pages.forEachIndexed { index, page -> tops[index + 1] = tops[index] + pageHeight(page) + gap }
    moveTo(offsetX, offsetY)
  }

  private fun pageHeight(page: PageSize) = width.toFloat() * page.height / max(page.width, 1)

  /** A document shorter than the view sits in its middle. */
  private fun marginTop() = max(0f, (height - tops.last() * zoom) / 2)

  private fun maxX() = max(0f, width * (zoom - 1f))

  private fun maxY() = max(0f, tops.last() * zoom - height)

  private fun moveTo(x: Float, y: Float) {
    offsetX = x.coerceIn(0f, maxX())
    offsetY = y.coerceIn(0f, maxY())
    tellPage()
    invalidate()
    removeCallbacks(sharpen)
    if (zoom > 1.01f) postDelayed(sharpen, SHARPEN_AFTER_MS)
  }

  private fun zoomTo(wanted: Float, focusX: Float, focusY: Float) {
    val next = wanted.coerceIn(1f, MAX_ZOOM)
    val before = marginTop()
    val x = (offsetX + focusX) / zoom
    val y = (offsetY + focusY - before) / zoom
    zoom = next
    moveTo(x * next - focusX, y * next - focusY + marginTop())
  }

  /** The page under the middle of the view. */
  private fun tellPage() {
    if (pages.isEmpty() || height == 0) return
    val page = pageAt((offsetY + height / 2f - marginTop()) / zoom) + 1
    if (page == shownPage) return
    shownPage = page
    onPage(mapOf("page" to page, "count" to pages.size))
  }

  private fun pageAt(y: Float): Int {
    val found = tops.binarySearch(y)
    val index = if (found >= 0) found else -found - 2
    return index.coerceIn(0, pages.size - 1)
  }

  private fun visiblePages(): IntRange {
    val margin = marginTop()
    return pageAt((offsetY - margin) / zoom)..pageAt((offsetY + height - margin) / zoom)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (pages.isEmpty() || width == 0) return
    // React Native's containers let a child draw outside its box: over the header, here.
    canvas.clipRect(0, 0, width, height)
    val visible = visiblePages()
    for (index in visible) {
      val top = tops[index] * zoom - offsetY + marginTop()
      place.set(-offsetX, top, width * zoom - offsetX, top + pageHeight(pages[index]) * zoom)
      canvas.drawRect(place, paper)
      val picture = pictures.get(index)
      if (picture == null) drawPage(index) else canvas.drawBitmap(picture, null, place, paint)
      for (part in sharp) {
        if (part.page != index || part.zoom != zoom) continue
        canvas.drawBitmap(part.picture, part.left - offsetX, top + part.top, paint)
      }
    }
    // The next page is ready before it scrolls in.
    if (visible.last + 1 < pages.size && pictures.get(visible.last + 1) == null) drawPage(visible.last + 1)
  }

  private fun drawPage(index: Int) {
    val source = document ?: return
    if (!drawing.add(index)) return
    val page = pages[index]
    val wide = width
    val scale = min(wide.toFloat() / max(page.width, 1), MAX_PICTURE_SIDE / max(page.height, 1))
    source.draw(
      index = index,
      scale = scale,
      left = 0f,
      top = 0f,
      width = (page.width * scale).roundToInt().coerceAtLeast(1),
      height = (page.height * scale).roundToInt().coerceAtLeast(1),
      wanted = { wide == width && pages.isNotEmpty() && index in nearby() },
    ) { picture ->
      if (wide != width) return@draw
      drawing.remove(index)
      // Null: scrolled past before its turn. It is asked for again if it came back meanwhile.
      if (picture != null) pictures.put(index, picture)
      if (picture != null || index in nearby()) invalidate()
    }
  }

  private fun nearby(): IntRange = visiblePages().let { it.first - 1..it.last + 1 }

  private fun drawSharp() {
    val source = document ?: return
    if (pages.isEmpty()) return
    sharpRound += 1
    val round = sharpRound
    val atZoom = zoom
    val parts = mutableListOf<Sharp>()
    val visible = visiblePages().toList()
    var left = visible.size
    for (index in visible) {
      val page = pages[index]
      val pageTop = tops[index] * zoom - offsetY + marginTop()
      val partTop = max(0f, -pageTop)
      val partBottom = min(pageHeight(page) * zoom, height - pageTop)
      val partHeight = (partBottom - partTop).roundToInt()
      val partLeft = offsetX
      if (partHeight <= 0) {
        left -= 1
        continue
      }
      source.draw(
        index = index,
        scale = width * zoom / max(page.width, 1),
        left = partLeft,
        top = partTop,
        width = width,
        height = partHeight,
        wanted = { round == sharpRound },
      ) { picture ->
        if (round != sharpRound) return@draw
        if (picture != null) parts.add(Sharp(index, atZoom, partLeft, partTop, picture))
        left -= 1
        if (left == 0) {
          sharp = parts
          invalidate()
        }
      }
    }
  }

  override fun computeScroll() {
    if (!scroller.computeScrollOffset()) return
    moveTo(scroller.currX.toFloat(), scroller.currY.toFloat())
    postInvalidateOnAnimation()
  }

  /** Keeps the app's own swipes off this touch. */
  private fun holdTouch() {
    parent?.requestDisallowInterceptTouchEvent(true)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.pointerCount > 1 || zoom > 1f) holdTouch()
    scaleDetector.onTouchEvent(event)
    if (!scaleDetector.isInProgress) gestureDetector.onTouchEvent(event)
    return true
  }

  override fun canScrollVertically(direction: Int) = if (direction < 0) offsetY > 0f else offsetY < maxY()

  override fun canScrollHorizontally(direction: Int) = if (direction < 0) offsetX > 0f else offsetX < maxX()

  private companion object {
    const val MAX_ZOOM = 8f
    const val DOUBLE_TAP_ZOOM = 2.5f
    const val SHARPEN_AFTER_MS = 120L
    const val PICTURES_BYTES = 64 * 1024 * 1024
    const val MAX_PICTURE_SIDE = 8192f
  }
}
