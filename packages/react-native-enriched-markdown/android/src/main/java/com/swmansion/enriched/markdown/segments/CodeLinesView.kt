package com.swmansion.enriched.markdown.segments

import android.content.Context
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The lines of a code block, stacked as text views of at most [LINES_PER_PART] lines.
 *
 * A code block in a streaming reply gets new text many times a second. As one text view, every
 * line would be laid out and drawn again each time; here only the parts whose text or colors
 * changed are, which while code grows is the last one.
 */
internal class CodeLinesView(
  context: Context,
  private val createTextView: () -> TextView,
  private val styleText: (code: String, tokens: IntArray) -> CharSequence,
) : LinearLayout(context) {
  private class Part(
    val view: TextView,
  ) {
    var code: String? = null
    var tokens: IntArray = NO_TOKENS
  }

  private val parts = ArrayList<Part>()

  init {
    orientation = VERTICAL
    layoutDirection = View.LAYOUT_DIRECTION_LTR
  }

  /** [tokens] are (start, end, role) triplets into [code], in order; null when it has no colors. */
  fun setCode(
    code: String,
    tokens: IntArray?,
  ) {
    var firstToken = 0
    var count = 0
    forEachPart(code) { start, end ->
      val all = tokens ?: NO_TOKENS
      while (firstToken < all.size && all[firstToken + 1] <= start) firstToken += 3
      var tokensEnd = firstToken
      while (tokensEnd < all.size && all[tokensEnd] < end) tokensEnd += 3
      val partTokens =
        IntArray(tokensEnd - firstToken) { index ->
          val value = all[firstToken + index]
          if (index % 3 == 2) value else value.coerceIn(start, end) - start
        }

      val part = parts.getOrNull(count) ?: addPart()
      count++
      val partCode = code.substring(start, end)
      if (part.code != partCode || !part.tokens.contentEquals(partTokens)) {
        part.code = partCode
        part.tokens = partTokens
        part.view.text = styleText(partCode, partTokens)
      }
    }
    while (parts.size > count) removeView(parts.removeAt(parts.lastIndex).view)
  }

  private fun addPart(): Part {
    val part = Part(createTextView())
    parts.add(part)
    addView(part.view, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    return part
  }

  companion object {
    const val LINES_PER_PART = 40
    private val NO_TOKENS = IntArray(0)

    /** Calls [action] with the range of each part. The newline between two parts is in neither. */
    inline fun forEachPart(
      code: String,
      action: (start: Int, end: Int) -> Unit,
    ) {
      var start = 0
      while (true) {
        val end = endOfPart(code, start)
        action(start, end)
        if (end == code.length) return
        start = end + 1
      }
    }

    // A part never ends on an empty line: Android draws the empty last line of a text without its
    // line height, so the block would be shorter than as one text.
    fun endOfPart(
      code: String,
      start: Int,
    ): Int {
      var end = start - 1
      repeat(LINES_PER_PART) {
        end = code.indexOf('\n', end + 1)
        if (end < 0) return code.length
      }
      while (end == start || code[end - 1] == '\n') {
        end = code.indexOf('\n', end + 1)
        if (end < 0) return code.length
      }
      return end
    }
  }
}
