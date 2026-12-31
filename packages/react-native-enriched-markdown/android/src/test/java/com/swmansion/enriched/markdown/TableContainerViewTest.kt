package com.swmansion.enriched.markdown

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import com.swmansion.enriched.markdown.parser.MarkdownASTNode
import com.swmansion.enriched.markdown.segments.TableContainerView
import com.swmansion.enriched.markdown.test.MarkdownRenderTestSupport
import com.swmansion.enriched.markdown.test.TestAstFactory.latexMathInline
import com.swmansion.enriched.markdown.test.TestAstFactory.table
import com.swmansion.enriched.markdown.test.TestAstFactory.text
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.ceil

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(manifest = Config.NONE, sdk = [34])
class TableContainerViewTest {
  private val context: Context get() = RuntimeEnvironment.getApplication()

  private fun rows(vararg rows: String): MarkdownASTNode =
    table(*rows.map { row -> row.split("|").map { text(it) } }.toTypedArray())

  private fun view() = TableContainerView(context, MarkdownRenderTestSupport.styleConfig())

  private fun grid(view: TableContainerView) = (view.getChildAt(0) as ViewGroup).getChildAt(0) as ViewGroup

  private fun children(view: TableContainerView): List<View> = grid(view).let { grid -> (0 until grid.childCount).map(grid::getChildAt) }

  private fun cellOf(
    view: TableContainerView,
    text: String,
  ): View = children(view).single { (it as? ViewGroup)?.getChildAt(0)?.let { cell -> (cell as TextView).text.toString() } == text }

  /** What a table shows, in reading order: where each box sits, its size, its text and what a screen reader says. */
  private fun picture(view: TableContainerView): List<String> =
    children(view)
      .map { child ->
        val params = child.layoutParams as FrameLayout.LayoutParams
        val text = ((child as? ViewGroup)?.getChildAt(0) as? TextView)?.text
        "${params.topMargin},${params.leftMargin} ${params.width}x${params.height} $text ${child.contentDescription}"
      }.sorted() + "${grid(view).layoutParams.width}x${grid(view).layoutParams.height}"

  private fun assertLikeNew(
    view: TableContainerView,
    node: MarkdownASTNode,
  ) {
    val fresh = view().apply { applyTableNode(node) }
    assertEquals(picture(fresh), picture(view))
    assertEquals(
      grid(view).layoutParams.height,
      ceil(TableContainerView.measureTableNodeHeight(node, MarkdownRenderTestSupport.styleConfig(), context)).toInt(),
    )
  }

  @Test
  fun `a new row leaves the views of the rows above it alone`() {
    val view = view()
    view.applyTableNode(rows("What it is called|Use", "first|a long enough text", "sec"))
    val first = cellOf(view, "first")

    val grown = rows("What it is called|Use", "first|a long enough text", "second|b", "third|c")
    view.applyTableNode(grown)

    assertSame(first, cellOf(view, "first"))
    assertLikeNew(view, grown)
  }

  @Test
  fun `a cell that grows onto a second line moves the rows after it`() {
    val view = view()
    val long = "word ".repeat(40).trim()
    view.applyTableNode(rows("Name|Use", "first|$long", "second|b", "third|c"))
    val first = cellOf(view, "first")

    val changed = rows("Name|Use", "first|$long", "second|$long $long", "third|c")
    view.applyTableNode(changed)

    assertSame(first, cellOf(view, "first"))
    assertLikeNew(view, changed)
  }

  @Test
  fun `a wider column draws every row again`() {
    val view = view()
    view.applyTableNode(rows("A|B", "first|b"))
    val first = cellOf(view, "first")

    val wider = rows("A|B", "first|b", "a much longer first cell than before|c")
    view.applyTableNode(wider)

    assertNotSame(first, cellOf(view, "first"))
    assertLikeNew(view, wider)
  }

  @Test
  fun `rows that went away take their views with them`() {
    val view = view()
    view.applyTableNode(rows("A|B", "first|b", "second|c", "third|d"))

    val shorter = rows("A|B", "first|b")
    view.applyTableNode(shorter)

    assertLikeNew(view, shorter)
  }

  @Test
  fun `a row of a body is drawn again when it becomes the head`() {
    val view = view()
    view.applyTableNode(rows("A|B", "first|b"))

    val moved = rows("first|b", "A|B")
    view.applyTableNode(moved)

    assertLikeNew(view, moved)
  }

  @Test
  fun `a formula in a cell looks the same as in a new table`() {
    val view = view()
    val head = listOf(text("A"), text("B"))
    view.applyTableNode(table(head, listOf(latexMathInline("x^2"), text("b"))))

    val grown = table(head, listOf(latexMathInline("x^2"), text("b")), listOf(latexMathInline("y"), text("c")))
    view.applyTableNode(grown)

    assertEquals(picture(view().apply { applyTableNode(grown) }), picture(view))
  }
}
