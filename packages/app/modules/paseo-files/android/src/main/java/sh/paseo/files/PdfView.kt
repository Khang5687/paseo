package sh.paseo.files

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.net.Uri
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
import kotlin.math.sqrt

/**
 * A PDF's pages under each other, as wide as the view. Drag scrolls, two fingers zoom, a double
 * tap zooms in and out. Each page on screen is drawn once, at full width or at the largest size
 * its picture may have; when that is too coarse for the screen, the part on screen is drawn again
 * sharp once the fingers rest.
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

  /** Whole pages, by page number. */
  private val pictures = HashMap<Int, Bitmap>()
  private val drawing = HashSet<Int>()

  /** The pages worth drawing, and which set of pictures they are for. The worker reads both. */
  @Volatile private var nearby = IntRange.EMPTY
  @Volatile private var pictureRound = 0

  /** The part of one page that is on screen, at the zoom it was drawn for. */
  private class Sharp(val page: Int, val zoom: Float, val left: Float, val top: Float, val picture: Bitmap)
  private var sharp: List<Sharp> = emptyList()
  @Volatile private var sharpRound = 0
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
          if (scaleDetector.isInProgress) return true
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
    // After a long press the detector reports no drag until the finger lifts.
    gestureDetector.setIsLongpressEnabled(false)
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
    nearby = IntRange.EMPTY
    tops = FloatArray(1)
    zoom = 1f
    offsetX = 0f
    offsetY = 0f
    shownPage = 0
    clearPictures()
  }

  private fun clearPictures() {
    pictures.clear()
    drawing.clear()
    pictureRound += 1
    sharp = emptyList()
    sharpRound += 1
  }

  /** Several PDFs can be open in tabs; only the one that is seen holds pictures. */
  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    if (isVisible) {
      moveTo(offsetX, offsetY)
    } else {
      removeCallbacks(sharpen)
      clearPictures()
    }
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
    val visible = visiblePages()
    nearby = if (visible.isEmpty()) IntRange.EMPTY else visible.first - 1..visible.last + 1
    tellPage()
    invalidate()
    removeCallbacks(sharpen)
    if (visible.any { isCoarse(pages[it]) }) postDelayed(sharpen, SHARPEN_AFTER_MS)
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
    if (pages.isEmpty() || width == 0) return IntRange.EMPTY
    val margin = marginTop()
    return pageAt((offsetY - margin) / zoom)..pageAt((offsetY + height - margin) / zoom)
  }

  /** Pixels to the point in a page's picture: what fills the width, or less for a picture too big. */
  private fun pictureScale(page: PageSize): Float {
    val wide = max(page.width, 1).toFloat()
    val high = max(page.height, 1).toFloat()
    return minOf(width / wide, MAX_PICTURE_SIDE / high, sqrt(MAX_PICTURE_PIXELS / (wide * high)))
  }

  private fun isCoarse(page: PageSize) =
    pictureScale(page) * 1.01f < width * zoom / max(page.width, 1)

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val visible = visiblePages()
    if (visible.isEmpty()) return
    // React Native's containers let a child draw outside its box: over the header, here.
    canvas.clipRect(0, 0, width, height)
    for (index in visible) {
      val top = tops[index] * zoom - offsetY + marginTop()
      place.set(-offsetX, top, width * zoom - offsetX, top + pageHeight(pages[index]) * zoom)
      canvas.drawRect(place, paper)
      val picture = pictures[index]
      if (picture == null) drawPage(index) else canvas.drawBitmap(picture, null, place, paint)
      for (part in sharp) {
        if (part.page != index || part.zoom != zoom) continue
        canvas.drawBitmap(part.picture, part.left - offsetX, top + part.top, paint)
      }
    }
    // The next page is ready before it scrolls in.
    if (visible.last + 1 < pages.size && visible.last + 1 !in pictures) drawPage(visible.last + 1)
  }

  private fun drawPage(index: Int) {
    val source = document ?: return
    if (!drawing.add(index)) return
    val page = pages[index]
    val scale = pictureScale(page)
    val round = pictureRound
    source.draw(
      index = index,
      scale = scale,
      left = 0f,
      top = 0f,
      width = (page.width * scale).roundToInt().coerceAtLeast(1),
      height = (page.height * scale).roundToInt().coerceAtLeast(1),
      wanted = { round == pictureRound && index in nearby },
    ) { picture ->
      if (round != pictureRound) return@draw
      drawing.remove(index)
      // Null: scrolled past before its turn. It is asked for again if it came back meanwhile.
      if (picture != null) keep(index, picture)
      if (picture != null || index in nearby) invalidate()
    }
  }

  /**
   * Makes room by dropping the pages farthest away, never one onDraw asks for: it would ask again
   * at once, and two pages that do not fit together would be redrawn for as long as they show.
   */
  private fun keep(index: Int, picture: Bitmap) {
    pictures[index] = picture
    val visible = visiblePages()
    val needed = visible.first..visible.last + 1
    var bytes = pictures.values.sumOf { it.byteCount }
    for (far in pictures.keys.filter { it !in needed }.sortedByDescending { abs(it - visible.first) }) {
      if (bytes <= PICTURES_BYTES) return
      bytes -= pictures.remove(far)?.byteCount ?: 0
    }
  }

  private fun drawSharp() {
    val source = document ?: return
    // Turned while hidden; it is asked for again when the view is seen.
    if (!isShown) return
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
    // It sees the pinch too, though onScroll ignores it: a drag goes on from where the fingers are.
    gestureDetector.onTouchEvent(event)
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
    /** 16 MB, at 4 bytes a pixel. */
    const val MAX_PICTURE_PIXELS = 4f * 1024 * 1024
  }
}
