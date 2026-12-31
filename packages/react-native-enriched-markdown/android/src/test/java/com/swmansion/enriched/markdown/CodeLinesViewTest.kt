package com.swmansion.enriched.markdown

import android.content.Context
import android.text.SpannableString
import android.text.Spanned
import android.view.View
import android.widget.TextView
import com.swmansion.enriched.markdown.segments.CodeLinesView
import com.swmansion.enriched.markdown.spans.LineHeightSpan
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CodeLinesViewTest {
  private val context: Context = RuntimeEnvironment.getApplication()
  private val styled = mutableListOf<Pair<String, IntArray>>()
  private val view = CodeLinesView(context, ::textView, ::style)

  private fun textView() = TextView(context).apply { includeFontPadding = false }

  private fun style(
    code: String,
    tokens: IntArray,
  ): CharSequence {
    styled += Pair(code, tokens)
    return withLineHeight(code)
  }

  private fun withLineHeight(code: String) =
    SpannableString(code).apply {
      if (isNotEmpty()) setSpan(LineHeightSpan(60f), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

  private fun lines(range: IntRange) = range.joinToString("\n") { "line $it" }

  private fun shown() = (0 until view.childCount).joinToString("\n") { (view.getChildAt(it) as TextView).text }

  private fun heightOf(target: View): Int {
    val any = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    target.measure(any, any)
    return target.measuredHeight
  }

  @Test fun showsEveryLineAtTheHeightOfOneText() {
    val emptyAtTheEdge = lines(1..95).replace("line 40\n", "\n").replace("line 81\n", "\n")
    val codes =
      listOf("", "one", lines(1..40), lines(1..41), lines(1..95), "a" + "\n".repeat(60) + "b", emptyAtTheEdge)
    codes.forEach { code ->
      view.setCode(code, null)
      assertEquals(code, shown())
      assertEquals(heightOf(textView().apply { text = withLineHeight(code) }), heightOf(view))
    }
  }

  @Test fun growingCodeSetsTheLastPartOnly() {
    view.setCode(lines(1..95), null)
    val first = view.getChildAt(0)
    styled.clear()

    view.setCode(lines(1..95) + " more", null)
    assertEquals(listOf(lines(81..95) + " more"), styled.map { it.first })
    assertSame(first, view.getChildAt(0))

    view.setCode(lines(1..30), null)
    assertEquals(1, view.childCount)
    assertEquals(lines(1..30), shown())
  }

  @Test fun colorsLandInTheirPartAndNewColorsSetItAgain() {
    val code = lines(1..41)
    val last = code.lastIndexOf('\n') + 1
    // The second token runs from the last line of the first part into the second part.
    view.setCode(code, intArrayOf(0, 4, 1, last - 5, last + 4, 2))
    assertArrayEquals(intArrayOf(0, 4, 1, last - 5, last - 1, 2), styled[0].second)
    assertArrayEquals(intArrayOf(0, 4, 2), styled[1].second)

    styled.clear()
    view.setCode(code, intArrayOf(0, 4, 1, last - 5, last + 4, 3))
    assertEquals(2, styled.size)
    view.setCode(code, intArrayOf(0, 4, 1, last - 5, last + 4, 3))
    assertEquals(2, styled.size)
  }
}
