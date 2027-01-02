package com.swmansion.enriched.markdown.utils.text.view

import android.view.View
import android.widget.TextView
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.swmansion.enriched.markdown.events.TextPressEvent

/**
 * Implemented by the React-tagged host views, like [ImagePressHost], so
 * [LinkLongPressMovementMethod] can report a tap on plain text.
 */
interface TextPressHost {
  val textPressEnabled: Boolean

  fun emitOnTextPress(
    textView: TextView,
    offset: Int,
  )
}

/** The text up to the end of the line that holds [offset]. A line ends at a line break, not where it wraps. */
internal fun CharSequence.throughLineAt(offset: Int): String {
  val end = indexOf('\n', offset)
  return substring(0, if (end < 0) length else end)
}

internal fun View.emitTextPressEvent(text: String) {
  val reactContext = context as? ReactContext ?: return
  val surfaceId = UIManagerHelper.getSurfaceId(reactContext)
  UIManagerHelper
    .getEventDispatcherForReactTag(reactContext, id)
    ?.dispatchEvent(TextPressEvent(surfaceId, id, text))
}
